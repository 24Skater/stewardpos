# User accounts

Staff accounts are managed under **Admin → Roles & Users → Users**. A user is a
person who signs in to the admin screens; the till itself is unlocked with a
cashier PIN (see [register-management.md](./register-management.md)).

## Adding and managing users

- **Add User** takes a name, email, starting password and one or more roles.
  The password must pass the same policy the sign-in screen enforces.
- **Edit** changes name, roles or password (leave the password blank to
  keep it), and whether the person may approve manager overrides at the till.
  The sign-in email cannot be changed here: it belongs to the person's sign-in
  identity.
- **Deactivate** stops a user signing in from their next request onward. Someone who types the right
  password for a deactivated account is told "This account is not active. Ask an administrator to
  reactivate it." (HTTP 403); a wrong password still gets the same "Invalid credentials" as for any
  unknown address, so the message never confirms an account exists. On a hosted organization this is
  about that organization's row only. Their
  sales, shifts and audit history stay attached to them; **Reactivate** undoes it.
- New users appear in **Cashier PINs** below, where they can be given a PIN.

### Sign-in identity, passwords and lockout

Each person's password, failed-attempt counter, lock and forced-change flag live
on a **sign-in identity** (T-62b, `docs/plans/T-62-MULTI-ORG-DESIGN.md`), not on
the per-organization user row. Today every identity has one user row, so
nothing looks different, with these effects:

- Five wrong passwords lock the identity for 15 minutes. **Unlock** (Cashier
  PINs screen) clears it, but only for a person who has a user row in no other
  organization; otherwise the lock clears on its own.
- Setting someone's password from **Edit** follows the same rule: an admin
  cannot set the password of a person who also works in another organization.
- A password change, an admin reset or a lockout ends every older session of
  that person, in every organization, at their next request. Changing your own
  password signs you in again with a fresh session. Till (PIN) sessions are
  not affected.

### Adding people on a hosted organization

On a hosted organization **Add user** sends an invite: the person gets a one-time link (72 hours) and
the admin sets no password. If the person already has a StewardPOS sign-in from another organization,
they enter that password on the accept page, which adds this organization to their sign-in without
changing it; otherwise they choose one. Until they accept, the user cannot sign in with a password and
you cannot set one for them. A user who has not accepted can still be given a PIN for the till. Standalone
installs keep the current form, where the admin types the password.

On a hosted organization the Add User dialog has no password field and its button reads **Send invite**. When the invite goes out you see "Invite sent to <email>". If the email could not be sent, a message stays at the top of the list until you dismiss it, and **Resend invite** on that person's row tries again.

If the email does not arrive (the admin is told when it could not be sent), use **Resend invite** on that
person's row. It appears only for a user who has not accepted yet; each resend replaces the earlier link,
so only the newest one works, and the link is only ever emailed, never shown to the admin.

### Working in several organizations

A person who works in two or more hosted organizations sees an **organization** menu in the admin
sidebar (T-62d). Choosing one signs them in to that organization on its own web address: the server
hands the browser a one-time link that works for 60 seconds, once, only on that organization's
address, and only while they are still an active, back-office user there. The session in the first
organization stays open. Removing someone from an organization removes it from their menu and ends
their access there only. The menu is not shown on a standalone install or to someone in one
organization, and a cashier on a PIN session cannot use it. Organizations never see which others a
person belongs to.

### Lockout protection

The server refuses any change that would leave the store with nobody able to
administer it (`backend/src/services/adminLockout.ts`):

- you cannot deactivate, delete, or remove the admin role from your own account;
- nobody can deactivate, delete or demote the last active admin.

## Google sign-in and OIDC (planned)

Not built yet. This is how it is meant to fit, so that today's accounts carry
over unchanged.

**Google is one OIDC provider.** Sign-in is implemented once against OpenID
Connect (issuer `https://accounts.google.com` for Google; Microsoft Entra,
Okta, Authentik, Keycloak and the rest by issuer URL). There is no separate
Google integration to maintain.

**The user record stays the account.** SSO is another way of proving you are a
user that already exists, not a second kind of account. Roles, status, PIN and
override approval all stay on the user, whichever way they sign in.

**Invite-only by default.** An admin adds the person on the Users screen first,
as today. On their first SSO sign-in, the provider's *verified* email
(`email_verified: true`) is matched to an **active** user and the identity is
linked. An unknown email is refused, not auto-created. Automatic creation (for
example "anyone at `@yourshop.com` joins as Cashier") can be offered later as an
explicit, off-by-default setting.

**Linked by issuer and subject, not email.** The link stores the provider's
`iss` + `sub`, which never change; after the first sign-in the email is not used
to match again. That way a renamed mailbox does not break sign-in, and a reused
address cannot inherit someone else's account.

**Roles stay in StewardPOS.** The provider says who someone is; StewardPOS
decides what they can do. Mapping identity-provider groups to roles is a
possible later addition, not the starting point.

**What changes, concretely:**

| Piece | Change |
|---|---|
| `users.password_hash` | Becomes nullable, so a user can be SSO-only |
| `user_identities` (new) | `user_id`, `issuer`, `subject`, `linked_at`; unique on (`issuer`, `subject`) |
| Configuration | Issuer URL and client ID in settings; the client secret in the environment, never the database |
| Routes | `/api/auth/oidc/start` and `/callback` (authorization code + PKCE, `state` and `nonce` checked) issuing the same session as password sign-in |
| Users screen | A sign-in method per user (password, SSO, or both), "linked" status, and an unlink action |
| Sign-in screen | "Continue with Google" / "Sign in with SSO" beside the password form |

**What stays the same:** deactivation (checked on every request, so it applies
to SSO users too); till PINs (cashiers do not SSO into a register); audit
attribution. Password policy and password lockout apply only to password
sign-in; MFA for SSO users is the provider's job.

**Keep a way back in.** If the provider is misconfigured or down, SSO-only
admins cannot sign in. Keep at least one admin with a password. When SSO lands,
the lockout rule above should count only admins who can still sign in.
