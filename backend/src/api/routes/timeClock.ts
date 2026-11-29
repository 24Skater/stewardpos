import { Router, Response, NextFunction } from 'express';
import { z } from 'zod';
import rateLimit from 'express-rate-limit';
import config from '../../config';
import { authenticate, AuthRequest } from '../middleware/auth';
import { requirePermission } from '../middleware/authorize';
import { requireRegisterToken, type AuthenticatedRegisterRequest } from '../middleware/registerAuth';
import { ValidationError } from '../../utils/errors';
import * as timeClock from '../../services/timeClock';
import type { EntryHours } from '../../services/timeClock';

const router = Router();

/**
 * Time clock.
 *
 * POST  /api/time-clock/clock-in | clock-out | break-start | break-end
 *       Punch with a PIN at a paired register (X-Register-Token, no user session), like signing on
 *       to a till. Wrong PINs share the till's lockout and are rate limited per register.
 * GET   /api/time-clock/entries    hours for a range: your own for anyone signed in; everyone's
 *       (userId optional) with `timeclock:read`. Range is widened to whole Monday-start store weeks.
 * PATCH /api/time-clock/entries/:id  correct a punch: `timeclock:write`, a reason, and a supervisor's PIN.
 *
 * The whole feature is off until settings.features.timeClock is on. Times in responses are ISO UTC.
 */

const PIN = z.string().regex(/^\d{4,32}$/, 'A PIN is digits only');
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates are YYYY-MM-DD');
const instant = z.string().datetime({ offset: true }).transform((value) => Date.parse(value));

const punchSchema = z.object({
  pin: PIN,
  eventLabel: z.string().trim().min(1).max(100).optional(),
  isVolunteer: z.boolean().optional(),
});

const querySchema = z.object({
  userId: z.string().uuid().optional(),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
});

const editSchema = z
  .object({
    clockInAt: instant.optional(),
    clockOutAt: instant.optional(),
    reason: z.string().trim().min(3, 'A reason is required').max(500),
    supervisorPin: PIN,
  })
  .refine((body) => body.clockInAt !== undefined || body.clockOutAt !== undefined, {
    message: 'Give a new clockInAt or clockOutAt',
  });

function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ValidationError(parsed.error.issues[0].message);
  return parsed.data;
}

const iso = (ms: number | null): string | null => (ms == null ? null : new Date(ms).toISOString());

function entryToWire(entry: EntryHours) {
  return {
    ...entry,
    clockInAt: iso(entry.clockInAt),
    clockOutAt: iso(entry.clockOutAt),
    breaks: entry.breaks.map((b) => ({ ...b, startAt: iso(b.startAt), endAt: iso(b.endAt) })),
  };
}

/** A fumbled PIN here counts against the register, not the whole shop. */
const punchLimiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max: config.rateLimit.maxShiftAttempts,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `timeclock:${(req as AuthenticatedRegisterRequest).tokenRegister?.id ?? 'unknown'}`,
  message: 'Too many PIN attempts. Please try again later.',
  standardHeaders: true,
  legacyHeaders: false,
});

const PUNCHES: Array<[string, timeClock.PunchAction]> = [
  ['clock-in', 'clock_in'],
  ['clock-out', 'clock_out'],
  ['break-start', 'break_start'],
  ['break-end', 'break_end'],
];

for (const [path, action] of PUNCHES) {
  router.post(`/${path}`, requireRegisterToken, punchLimiter, async (req: AuthenticatedRegisterRequest, res: Response, next: NextFunction) => {
    try {
      const body = parse(punchSchema, req.body ?? {});
      const { entry, userName } = await timeClock.punch(req, {
        register: req.tokenRegister as Record<string, unknown>,
        action,
        pin: body.pin,
        eventLabel: body.eventLabel,
        isVolunteer: body.isVolunteer,
      });
      res.status(201).json({ success: true, data: { name: userName, entry: entryToWire(timeClock.toEntryHours(entry, Date.now())) } });
    } catch (error) {
      next(error);
    }
  });
}

router.get('/entries', authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const result = await timeClock.readHours(req, parse(querySchema, req.query));
    res.json({ success: true, data: { ...result, entries: result.entries.map(entryToWire) } });
  } catch (error) {
    next(error);
  }
});

router.patch('/entries/:id', authenticate, requirePermission('timeclock', 'write'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const id = parse(z.string().uuid(), req.params.id);
    const entry = await timeClock.editEntry(req, id, parse(editSchema, req.body));
    res.json({ success: true, data: entryToWire(entry) });
  } catch (error) {
    next(error);
  }
});

export default router;
