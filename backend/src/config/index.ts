import dotenv from 'dotenv';
import { z } from 'zod';
import { assertProductionSecrets } from './secrets';
import { assertDistinctDbRoles } from './dbRoles';
import { assertPlatformConfig } from './platform';

// Load environment variables
dotenv.config();

// Configuration schema
const configSchema = z.object({
  // Server
  nodeEnv: z.enum(['development', 'production', 'test']).default('development'),
  port: z.coerce.number().default(3000),
  host: z.string().default('0.0.0.0'),

  // Database
  database: z.object({
    adapter: z.enum(['postgres', 'sqlite']),
    host: z.string().optional(),
    port: z.coerce.number().optional(),
    name: z.string().optional(),
    user: z.string().optional(),
    password: z.string().optional(),
    // The owner runs migrations, the seeder and the demo reset; `user` is the unprivileged app role
    // and `systemUser` is the BYPASSRLS role of the narrow system path (services/systemDb.ts).
    ownerUser: z.string().optional(),
    ownerPassword: z.string().optional(),
    systemUser: z.string().optional(),
    systemPassword: z.string().optional(),
    filename: z.string().optional(),
  }),

  // Steward platform (hosted, multi-tenant). All unset = a standalone single-shop install.
  platform: z.object({
    rootDomain: z.string().optional(),
    consoleUrl: z.string().optional(),
    serviceToken: z.string().optional(),
    entitlementGraceDays: z.number().int().min(0).max(365).default(14),
  }),

  // JWT
  jwt: z.object({
    secret: z.string().min(32),
    expiresIn: z.string().default('24h'),
  }),

  // CORS
  cors: z.object({
    origin: z.string().default('http://localhost:8080'),
  }),

  // Rate Limiting
  /**
   * How many reverse proxies sit in front of this app.
   *
   * Express only reads `X-Forwarded-For` when told to, and rate limiting keys on
   * the resulting client IP. Left at 0 behind the shipped nginx, every request
   * appears to come from the proxy - so the whole internet shares one bucket and
   * a single abusive client can lock out every store, including on the sign-in
   * limiter.
   *
   * Defaults to 0 because the opposite mistake is worse: trusting the header
   * when nothing sets it lets any client spoof its address and bypass the limits
   * entirely. Set it to the number of proxies you actually run.
   */
  trustProxy: z.coerce.number().int().min(0).default(0),

  rateLimit: z.object({
    windowMs: z.coerce.number().default(15 * 60 * 1000), // 15 minutes
    /**
     * Requests per window per IP, across the whole API.
     *
     * Measured against the real app: opening the register costs ~24 calls and
     * each sale adds ~3. The previous default of 100 therefore allowed roughly
     * 25 sales per quarter-hour for an entire store - every terminal shares one
     * public IP - so a normal Saturday would start returning 429s mid-shift.
     * This bounds abuse without bounding the business.
     */
    maxRequests: z.coerce.number().default(3000),
    /** Failed sign-in attempts per window per IP. Successes do not count. */
    maxLoginAttempts: z.coerce.number().default(10),
    /**
     * Attempts against `POST /api/registers/pair` per window per IP.
     * Successes do not count — same reasoning as `maxLoginAttempts`. `/pair`
     * mints a real device credential and is reachable with no session at
     * all, which makes it exactly the kind of endpoint brute-force
     * protection exists for.
     */
    maxPairAttempts: z.coerce.number().default(10),
    /** Inbound orders per window per API key, so one leaked or looping key cannot flood the order book. */
    maxInboundOrders: z.coerce.number().default(300),
    /**
     * Attempts against `POST /api/registers/:id/shifts` per window per IP.
     * Successes do not count. A six-digit PIN, typed at a till any employee
     * (or anyone standing at it) can reach, is a few hours of brute force
     * without this — see `services/pins.ts`.
     */
    maxShiftAttempts: z.coerce.number().default(10),
    /**
     * Attempts against `POST /api/registers/:id/overrides` per window per IP.
     * Successes do not count. A supervisor's PIN is entered at the same
     * public keypad a cashier's is — see `maxShiftAttempts` — so it needs the
     * same brute-force budget in front of it.
     */
    maxOverrideAttempts: z.coerce.number().default(10),
    /**
     * Lookups against `POST /api/gift-cards/lookup` per window per IP, hits and misses alike (the
     * per-caller lockout in `services/giftCardLockout.ts` counts the misses; this bounds the rate).
     */
    maxGiftCardLookups: z.coerce.number().default(60),
  }),

  // Email
  email: z.object({
    adapter: z.enum(['console', 'smtp', 'resend']).default('console'),
    from: z.string().default('noreply@stewardpos.local'),
    smtp: z.object({
      host: z.string().optional(),
      port: z.coerce.number().optional(),
      secure: z.coerce.boolean().optional(),
      user: z.string().optional(),
      password: z.string().optional(),
    }).optional(),
    resendApiKey: z.string().optional(),
    /** Hosted only: the most platform-add-on emails one org may send per UTC day. */
    platformDailyCap: z.coerce.number().int().min(0).default(200),
  }),

  // Hosted: the platform's own SMS account, used only for orgs with the SMS add-on.
  platformSms: z.object({
    accountSid: z.string().optional(),
    authToken: z.string().optional(),
    from: z.string().optional(),
    dailyCap: z.coerce.number().int().min(0).default(100),
  }),

  // Security
  security: z.object({
    /**
     * bcrypt cost factor for passwords, PINs, device tokens and override grants.
     *
     * Floored at 10 rather than merely defaulted: this is the one knob here
     * where a low value is silently worse than no knob, and `BCRYPT_ROUNDS=4`
     * in a hurried `.env` would weaken every credential in the install with no
     * visible symptom. Capped at 15 because the cost doubles per round and a
     * shift change should not queue behind key derivation.
     */
    bcryptRounds: z.coerce.number().int().min(10).max(15).default(10),

    /**
     * Failed password sign-ins before an account locks.
     *
     * Ten rather than the PIN's five (`services/pins.ts`). A PIN is six digits
     * typed on a keypad; a password is a long string typed on a keyboard,
     * sometimes with the wrong capitalisation or a stale one from a password
     * manager, so honest failures are simply more common. Ten still cuts an
     * attacker from "as many attempts as they have IP addresses" to ten per
     * lockout window, per account, in total.
     *
     * Floored at 3 rather than merely defaulted: a value of 1 would lock an
     * account on the first typo, which is a self-inflicted outage rather than a
     * security control.
     */
    passwordMaxFailures: z.coerce.number().int().min(3).default(10),

    /**
     * How long an account stays locked, in milliseconds. Default fifteen
     * minutes, matching the PIN lockout.
     *
     * Short on purpose. Every account lockout is also a denial-of-service
     * primitive - anyone who knows an address can hold it shut - and a short
     * window bounds that cost while still reducing the guessing rate by orders
     * of magnitude. A manager can clear it immediately in any case, via
     * `POST /api/admin/users/:id/password/unlock`.
     */
    passwordLockoutMs: z.coerce.number().int().min(60_000).default(15 * 60 * 1000),
  }),

  /**
   * Where uploaded images live.
   *
   * `localstorage` writes to the `uploads` volume on the API host and is right
   * for a single-backend install. `s3` targets any S3-compatible bucket —
   * Amazon's, or the s3 container in the Compose stack, via `S3_ENDPOINT`.
   *
   * The enum used to also offer `azure`, alongside an `azure` credentials
   * block. Nothing implemented it, so setting it validated cleanly and then
   * wrote to local disk anyway. An option that silently does something other
   * than what it says is worse than no option; it is gone until somebody
   * writes the adapter.
   */
  storage: z.object({
    adapter: z.enum(['localstorage', 's3']).default('localstorage'),
    s3: z.object({
      endpoint: z.string().optional(),
      region: z.string().optional(),
      bucket: z.string().optional(),
      accessKeyId: z.string().optional(),
      secretAccessKey: z.string().optional(),
    }).optional(),
  }),

  // Logging
  logging: z.object({
    level: z.enum(['error', 'warn', 'info', 'debug']).default('info'),
    file: z.string().optional(),
    /**
     * Rotation, in megabytes per file and files retained.
     *
     * The file transport had neither, so `/app/logs/app.log` grew without bound
     * on a Docker volume. A busy shop writes a line per request; left alone
     * that is a disk-full outage months after install, with nothing having
     * changed to cause it.
     */
    maxSizeMb: z.coerce.number().int().min(1).default(20),
    maxFiles: z.coerce.number().int().min(1).default(5),
  }),
});

export type AppConfig = z.infer<typeof configSchema>;

// Build configuration from environment variables
function buildConfig(): AppConfig {
  return {
    nodeEnv: (process.env.NODE_ENV as any) || 'development',
    port: parseInt(process.env.PORT || '3000', 10),
    host: process.env.HOST || '0.0.0.0',

    database: {
      adapter: (process.env.DB_ADAPTER as any) || 'postgres',
      host: process.env.DB_HOST,
      port: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : undefined,
      name: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      ownerUser: process.env.DB_OWNER_USER,
      ownerPassword: process.env.DB_OWNER_PASSWORD,
      systemUser: process.env.DB_SYSTEM_USER,
      systemPassword: process.env.DB_SYSTEM_PASSWORD,
      filename: process.env.DB_FILENAME,
    },

    platform: {
      rootDomain: process.env.PLATFORM_ROOT_DOMAIN || undefined,
      consoleUrl: process.env.PLATFORM_CONSOLE_URL || undefined,
      serviceToken: process.env.PLATFORM_SERVICE_TOKEN || undefined,
      entitlementGraceDays: parseGraceDays(process.env.ENTITLEMENT_GRACE_DAYS),
    },

    jwt: {
      secret: process.env.JWT_SECRET || '',
      expiresIn: process.env.JWT_EXPIRES_IN || '24h',
    },

    cors: {
      origin: process.env.CORS_ORIGIN || 'http://localhost:8080',
    },

    trustProxy: parseTrustProxy(process.env.TRUST_PROXY),

    rateLimit: {
      windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10),
      maxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '3000', 10),
      maxLoginAttempts: parseInt(process.env.RATE_LIMIT_MAX_LOGIN_ATTEMPTS || '10', 10),
      maxPairAttempts: parseInt(process.env.RATE_LIMIT_MAX_PAIR_ATTEMPTS || '10', 10),
      maxInboundOrders: parseInt(process.env.RATE_LIMIT_MAX_INBOUND_ORDERS || '300', 10),
      maxShiftAttempts: parseInt(process.env.RATE_LIMIT_MAX_SHIFT_ATTEMPTS || '10', 10),
      maxOverrideAttempts: parseInt(process.env.RATE_LIMIT_MAX_OVERRIDE_ATTEMPTS || '10', 10),
      maxGiftCardLookups: parseInt(process.env.RATE_LIMIT_MAX_GIFT_CARD_LOOKUPS || '60', 10),
    },

    email: {
      adapter: (process.env.EMAIL_ADAPTER as any) || 'console',
      from: process.env.EMAIL_FROM || 'noreply@stewardpos.local',
      smtp: {
        host: process.env.SMTP_HOST,
        port: process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT, 10) : undefined,
        secure: process.env.SMTP_SECURE === 'true',
        user: process.env.SMTP_USER,
        password: process.env.SMTP_PASSWORD,
      },
      resendApiKey: process.env.EMAIL_RESEND_API_KEY,
      platformDailyCap: parseInt(process.env.PLATFORM_EMAIL_DAILY_CAP || '200', 10),
    },

    platformSms: {
      accountSid: process.env.PLATFORM_TWILIO_ACCOUNT_SID || undefined,
      authToken: process.env.PLATFORM_TWILIO_AUTH_TOKEN || undefined,
      from: process.env.PLATFORM_TWILIO_FROM || undefined,
      dailyCap: parseInt(process.env.PLATFORM_SMS_DAILY_CAP || '100', 10),
    },

    security: {
      bcryptRounds: parseInt(process.env.BCRYPT_ROUNDS || '10', 10),
      passwordMaxFailures: parseInt(process.env.PASSWORD_MAX_FAILURES || '10', 10),
      passwordLockoutMs: parseInt(process.env.PASSWORD_LOCKOUT_MS || '900000', 10),
    },

    storage: {
      adapter: (process.env.STORAGE_ADAPTER as any) || 'localstorage',
      s3: {
        endpoint: process.env.S3_ENDPOINT,
        region: process.env.S3_REGION,
        bucket: process.env.S3_BUCKET,
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      },
    },

    logging: {
      level: (process.env.LOG_LEVEL as any) || 'info',
      file: process.env.LOG_FILE,
      maxSizeMb: parseInt(process.env.LOG_MAX_SIZE_MB || '20', 10),
      maxFiles: parseInt(process.env.LOG_MAX_FILES || '5', 10),
    },
  };
}

/** A whole number of hops. Express also takes 'true', 'loopback' and subnet lists; none of those are supported here. */
function parseTrustProxy(raw: string | undefined): number {
  const value = (raw ?? '').trim();
  if (value === '') return 0;
  if (!/^\d+$/.test(value)) throw new Error(`TRUST_PROXY must be a whole number of proxy hops, got "${value}".`);
  return Number(value);
}

/** Whole days, 0 to 365. "14d" or "1.5" must stop startup, not quietly become 14 or 1. */
function parseGraceDays(raw: string | undefined): number {
  const value = (raw ?? '').trim();
  if (value === '') return 14;
  if (!/^\d+$/.test(value) || Number(value) > 365) {
    throw new Error(`ENTITLEMENT_GRACE_DAYS must be a whole number of days from 0 to 365, got "${value}".`);
  }
  return Number(value);
}

// Validate and export configuration
let config: AppConfig;

try {
  const rawConfig = buildConfig();
  config = configSchema.parse(rawConfig);
  assertDistinctDbRoles(config.database);
  assertPlatformConfig(config.platform, config.nodeEnv);
  if (config.platform.rootDomain && config.database.adapter !== 'postgres') {
    throw new Error('PLATFORM_ROOT_DOMAIN needs DB_ADAPTER=postgres: SQLite is single-org and cannot host several tenants.');
  }
  // Same condition as isHosted() in services/platform/domain.ts (not imported: it imports this module).
  if ((config.platform.rootDomain?.trim() || config.platform.consoleUrl) && config.trustProxy < 1) {
    throw new Error('TRUST_PROXY must be set to the number of proxy hops (at least 1) when hosted (PLATFORM_ROOT_DOMAIN or PLATFORM_CONSOLE_URL is set): at 0 every tenant shares one rate-limit and gift-card lockout bucket, keyed on the proxy IP.');
  }

  // After the shape is valid, before anything uses it: a production install must
  // not be running on the secrets this repository publishes. The length check
  // above passes `CHANGE_THIS_MIN_32_CHARACTERS_SECRET` happily.
  assertProductionSecrets(process.env);
} catch (error) {
  console.error('❌ Configuration validation failed:');
  if (error instanceof z.ZodError) {
    error.issues.forEach((err) => {
      console.error(`  - ${err.path.join('.')}: ${err.message}`);
    });
  } else if (error instanceof Error) {
    console.error(error.message);
  }
  process.exit(1);
}

export default config;
