import jwt from 'jsonwebtoken';
import { currentOrgId } from './orgContext';
import config from '../config';

/**
 * How long an assumed session lives, in seconds.
 *
 * An assumed session bypasses device pairing, so unlike a real till session it
 * is not bounded by someone walking away from a physical terminal. Thirty
 * minutes means a forgotten one closes itself.
 */
export const TILL_SESSION_MAX_AGE = 30 * 60;

export interface SessionUser {
  id: string;
  email: string;
  roleIds: string[];
  orgId?: string;
}

export interface MintSessionInput {
  user: SessionUser;
  /**
   * The identity's session version at mint (T-62b). A password change, reset or lockout bumps it, and
   * authenticate then refuses this token on every org host. Omitted for till sessions, which rest on a
   * PIN and a device, not the password.
   */
  sessionVersion?: number;
  /** Present on a PIN session: binds the token's life to the shift's. */
  shiftId?: string;
  /** Present on any till session, including a no-PIN one that has no shift. */
  registerId?: string;
  /** Overrides `config.jwt.expiresIn`. Used only by `assume`. */
  maxAgeSeconds?: number;
  /**
   * Marks this as an admin "assume" session rather than an ordinary PIN
   * sign-on. `/refresh` reads it back off `req.tillSession` and refuses to
   * extend it — see the comment there for why a session that bypassed device
   * pairing must not be extendable past the cap it was minted with.
   */
  assumed?: boolean;
  /**
   * Marks this session's identity as the register itself, not a signed-on
   * user — the no-PIN session `POST /api/auth/till` mints when a register's
   * `requireSignIn` is off (see `api/routes/till.ts`). Its `user.email` is a
   * synthetic `register:<id>` value that no `getUserByEmail` lookup will ever
   * resolve, so `authenticate` reads this claim back and builds `req.user`
   * straight from the token instead — the same move `authenticateApiKey`
   * makes for a non-human caller, rather than a lookup that would 401 this
   * session on its very next request.
   */
  registerPrincipal?: boolean;
}

/**
 * Mint a session token.
 *
 * The single place a JWT is created, so the claim shape cannot drift between
 * the password login, a till sign-on, and an assumed session — `authenticate`
 * reads all three through one `TokenClaims` type.
 *
 * `shiftId` and `registerId` are omitted rather than set to null when absent:
 * `authenticate` branches on their presence, and a null would read as present.
 */
export function mintSession(input: MintSessionInput): { token: string; expiresIn: string } {
  const expiresIn = input.maxAgeSeconds ? `${input.maxAgeSeconds}s` : config.jwt.expiresIn;

  // jsonwebtoken's SignOptions type narrows `expiresIn` to `@types/ms`'s
  // StringValue union, which a plain `string` doesn't satisfy even though the
  // runtime accepts one (e.g. "24h", "1800s") — the same mismatch the route
  // this replaces used to carry as a `@ts-expect-error`. Asserting the type
  // here, once, keeps that suppression out of application code.
  const token = jwt.sign(
    {
      id: input.user.id,
      email: input.user.email,
      roleIds: input.user.roleIds,
      // Carried so a consumer can read the tenant without a lookup. The
      // middleware still prefers the stored value; see there for why.
      orgId: input.user.orgId ?? currentOrgId(),
      ...(input.sessionVersion === undefined ? {} : { sv: input.sessionVersion }),
      ...(input.shiftId ? { shiftId: input.shiftId } : {}),
      ...(input.registerId ? { registerId: input.registerId } : {}),
      ...(input.assumed ? { assumed: true } : {}),
      ...(input.registerPrincipal ? { registerPrincipal: true } : {}),
    },
    config.jwt.secret,
    { expiresIn: expiresIn as jwt.SignOptions['expiresIn'] }
  );

  return { token, expiresIn };
}
