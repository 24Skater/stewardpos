import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import bcrypt from 'bcryptjs';
import db from '../../services/database';
import logger from '../../utils/logger';
import { Migrator } from '../../services/migrator';
import { Seeder } from '../../services/seeder';
import config from '../../config';
import { PERMISSION_RESOURCES } from '../middleware/authorize';
import { ValidationError, getErrorMessage } from '../../utils/errors';
import { BCRYPT_ROUNDS } from '../../services/hashing';
import { passwordSchema } from '../../services/passwordPolicy';
import { createFirstAdmin, readPostgresSetupState } from '../../services/setupState';

const router = Router();

type SetupState = import('../../services/setupState').SetupState;

/**
 * Inspect whether this instance has already been provisioned.
 *
 * Postgres fails closed: only "not configured" or "no users table" is a first run, and any other
 * error propagates (the guard answers 503). The old behaviour treated every error as not-set-up,
 * which let anyone who could make the database error mint themselves an admin. SQLite keeps its
 * lenient read: a missing file or table is a genuine first run there.
 */
async function getSetupState(): Promise<SetupState> {
  if (config.database.adapter === 'postgres') {
    return readPostgresSetupState();
  }

  const sqliteDb = (db.getAdapter() as any).db;
  let isInitialized = false;
  try {
    const tables = sqliteDb.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='users'"
    ).get();
    isInitialized = !!tables;
  } catch (error) {
    isInitialized = false;
  }

  let hasAdminUser = false;
  if (isInitialized) {
    try {
      const result = sqliteDb.prepare(
        `SELECT COUNT(*) as count
         FROM users u
         JOIN user_roles ur ON u.id = ur.user_id
         JOIN roles r ON ur.role_id = r.id
         WHERE r.system_role = 'admin'`
      ).get() as any;
      hasAdminUser = (result?.count || 0) > 0;
    } catch (error) {
      hasAdminUser = false;
    }
  }

  return { isInitialized, hasAdminUser };
}

function setupStateUnavailable(res: Response, error: unknown) {
  logger.error('Setup state could not be read; refusing setup:', error);
  return res.status(503).json({
    success: false,
    error: 'The database could not be checked, so setup is unavailable. Try again once it is reachable.',
  });
}

/**
 * Refuse first-run setup operations once an admin already exists.
 *
 * These routes are deliberately unauthenticated so a fresh instance can be provisioned,
 * which means that without this guard anyone who can reach the API could re-run setup
 * against a live system and seize the admin account.
 */
export async function rejectIfAlreadySetUp(_req: Request, res: Response, next: NextFunction) {
  let hasAdminUser: boolean;
  try {
    ({ hasAdminUser } = await getSetupState());
  } catch (error) {
    return setupStateUnavailable(res, error);
  }

  if (hasAdminUser) {
    logger.warn('Rejected setup request: instance is already provisioned');
    return res.status(409).json({
      success: false,
      error: 'Setup has already been completed for this instance.',
    });
  }

  next();
}

// Setup state check - no auth required
router.get('/status', async (_req: Request, res: Response) => {
  let state: SetupState;
  try {
    state = await getSetupState();
  } catch (error) {
    return setupStateUnavailable(res, error);
  }
  const { isInitialized, hasAdminUser } = state;

  res.json({
    success: true,
    data: {
      isInitialized,
      hasAdminUser,
      needsSetup: !isInitialized || !hasAdminUser,
      databaseAdapter: config.database.adapter,
    },
  });
});

// Complete setup
/**
 * Every resource, granted outright — the administrator's permission object.
 *
 * Built from `PERMISSION_RESOURCES` rather than listed by hand. The hand-written
 * version here named seven resources and omitted `orders`, `returns`, and
 * `discounts` — the same drift that made `createRoleSchema` silently drop them.
 *
 * Harmless in practice today, because `system_role: 'admin'` bypasses
 * per-resource checks, so the incomplete object is never consulted. That is
 * precisely why it could sit here unnoticed, and precisely why it should not:
 * anything that ever reads these permissions directly, or any future removal of
 * the archetype bypass, would leave the founding administrator unable to take
 * orders or handle returns.
 */
function fullPermissions(): Record<string, { read: boolean; write: boolean; delete: boolean }> {
  return Object.fromEntries(
    PERMISSION_RESOURCES.map((resource) => [resource, { read: true, write: true, delete: true }])
  );
}

const setupSchema = z.object({
  // Admin user
  adminUser: z.object({
    name: z.string().min(1),
    email: z.string().email(),
    // Was `min(8)` while `POST /api/admin/users` said six. One rule now, and
    // the stricter one, since this is the account that creates the others.
    password: passwordSchema,
  }),

  // Which database: informational only, and it must match the server's own DB_ADAPTER.
  database: z.object({ adapter: z.enum(['postgres', 'sqlite']) }),

  // Authentication methods
  auth: z.object({
    methods: z.array(z.enum(['local', 'google', 'oidc'])).min(1),
    google: z.object({
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
    }).optional(),
    oidc: z.object({
      issuer: z.string().optional(),
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
    }).optional(),
  }),

  // Environment
  environment: z.enum(['development', 'staging', 'production']).default('production'),

  // Demo mode
  demoMode: z.boolean().default(false),

  // Data replication (optional)
  replication: z.object({
    enabled: z.boolean().default(false),
    source: z.enum(['dev', 'qa', 'prod']).optional(),
    target: z.enum(['dev', 'qa', 'prod']).optional(),
  }).optional(),
});

router.post('/complete', rejectIfAlreadySetUp, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const setupData = setupSchema.parse(req.body);

    // Setup provisions the database this server is already configured with (DB_* variables), nothing
    // else. A body naming a host, credentials or file used to repoint the running process at another
    // database; that is gone, and refusing loudly beats silently ignoring what the operator typed.
    const extraDatabaseFields = Object.keys(req.body?.database ?? {}).filter((key) => key !== 'adapter');
    if (extraDatabaseFields.length > 0) {
      return res.status(400).json({
        success: false,
        error:
          'Setup no longer accepts database connection details. Set the DB_* variables (see docs/guides/install-vps.md) ' +
          'and restart the server; setup then uses that database.',
      });
    }
    if (setupData.database.adapter !== config.database.adapter) {
      return res.status(400).json({
        success: false,
        error: `This server is configured for ${config.database.adapter} (DB_ADAPTER). Change DB_ADAPTER and restart to use ${setupData.database.adapter}.`,
      });
    }

    // Step 2: Run migrations
    logger.info('Running database migrations...');
    try {
      if (config.database.adapter === 'postgres' && !config.database.ownerUser) {
        // The container entrypoint already migrated as the owner, then dropped the owner's credentials
        // from this server. Migrating needs them, so there is nothing for the wizard to do here.
        logger.info('No database owner credentials on this server; relying on the migration run at start.');
      } else {
        const migrator = new Migrator();
        try {
          await migrator.runMigrations();
        } finally {
          // Closed either way. The migrator opens its own pool, and leaving it
          // open held connections against the freshly provisioned database for
          // the life of the process — the seeder below already does this; the
          // migrator was simply missed.
          await migrator.close();
        }
      }
    } catch (error: unknown) {
      logger.error('Migration failed:', error);
      return res.status(500).json({
        success: false,
        error: `Migration failed: ${getErrorMessage(error)}`,
      });
    }

    // Step 3: Create admin user
    logger.info('Creating admin user...');
    try {
      const adapter = db.getAdapter();
      const passwordHash = await bcrypt.hash(setupData.adminUser.password, BCRYPT_ROUNDS);

      if (config.database.adapter === 'postgres') {
        const created = await createFirstAdmin({
          email: setupData.adminUser.email,
          name: setupData.adminUser.name,
          passwordHash,
          adminPermissions: fullPermissions(),
        });
        if (created === 'duplicate-email') {
          return res.status(409).json({
            success: false,
            error: 'A user with that email address already exists.',
          });
        }
      } else {
        const sqliteDb = (adapter as any).db;
        
        // Get or create admin role
        let role = sqliteDb.prepare("SELECT id FROM roles WHERE system_role = ?").get('admin') as any;
        if (!role) {
          const roleResult = sqliteDb.prepare(
            `INSERT INTO roles (name, system_role, permissions)
             VALUES (?, ?, ?)
             RETURNING id`
          ).get(
            'Administrator',
            'admin',
            JSON.stringify(fullPermissions())
          );
          role = { id: roleResult.id };
        }

        // Create admin user. See the Postgres branch above — never upsert credentials
        // from an unauthenticated route.
        const userResult = sqliteDb.prepare(
          `INSERT INTO users (email, password_hash, name, status)
           VALUES (?, ?, ?, ?)
           ON CONFLICT (email) DO NOTHING
           RETURNING id`
        ).get(
          setupData.adminUser.email,
          passwordHash,
          setupData.adminUser.name,
          'active'
        );

        if (!userResult) {
          return res.status(409).json({
            success: false,
            error: 'A user with that email address already exists.',
          });
        }

        const userId = userResult.id;

        // Assign admin role (ids are TEXT hex, not rowids)
        sqliteDb.prepare(
          `INSERT OR IGNORE INTO user_roles (user_id, role_id) VALUES (?, ?)`
        ).run(userId, role.id);
      }
    } catch (error: unknown) {
      logger.error('Failed to create admin user:', error);
      return res.status(500).json({
        success: false,
        error: `Failed to create admin user: ${getErrorMessage(error)}`,
      });
    }

    // Step 4: Seed demo data if demo mode
    // Note: Seeder now checks for existing products to prevent duplicates
    if (setupData.demoMode) {
      logger.info('Seeding demo data...');
      try {
        // Forced: the wizard has just created the operator's own administrator,
        // so the database is no longer empty — but a demo install is asking for
        // the sample catalog on purpose. A production install is refused inside
        // the seeder regardless, which is what stops a demo-mode tick from
        // planting admin@demo.local on a live shop.
        const seeder = new Seeder();
        await seeder.seed(true);
        await seeder.close();
      } catch (error: unknown) {
        logger.warn('Demo seeding failed (non-critical):', error);
      }
    }

    // Step 5: Save configuration (write to .env or config file)
    // Note: In production, this should be handled by the deployment system
    // For now, we'll just log the configuration
    logger.info('Setup configuration:', {
      environment: setupData.environment,
      authMethods: setupData.auth.methods,
      demoMode: setupData.demoMode,
    });

    res.json({
      success: true,
      message: 'Setup completed successfully',
      data: {
        adminEmail: setupData.adminUser.email,
        environment: setupData.environment,
      },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ValidationError(error.issues[0].message));
    } else {
      next(error);
    }
  }
});

export default router;

