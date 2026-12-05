# T-62 One person, several organizations

Tier: opus design, then sonnet. Review: Y (identity, tenancy). Branch: feat/T-62-multi-org-accounts. Depends: T-56. Source: owner decision 12.

A volunteer who helps plant churches may administer several church organizations with one login.
- Design first: a short design doc ([T-62-MULTI-ORG-DESIGN.md](../T-62-MULTI-ORG-DESIGN.md), proposed, awaiting owner approval) reviewed by the owner before any code. It must settle: a global identity with per-org memberships (`org_memberships(user_id, org_id, role)`) or per-org users linked to one identity; how login picks an org; how the session token carries one org at a time; how switching reissues the token; how the hosted host check behaves on a switch (redirect to the other org's host). PIN and register sign-in stay per org.
- Then: login by email works across orgs; an org switcher lists the person's orgs and switches between them; each org's data stays isolated by RLS exactly as now.
- Lifts the T-56 limit (an email used in another org is no longer a 409).

## Tests
One email in two orgs; switching changes every read to the new org; a token for org A is refused on org B's host; removing a membership ends access to that org only.
