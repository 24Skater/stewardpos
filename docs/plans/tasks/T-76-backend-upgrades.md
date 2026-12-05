# T-76 Backend upgrades: ESLint and multer

Tier: sonnet. Review: Y (security). Branch: chore/T-76-backend-upgrades. Depends: T-75. Source: council decision 2026-12-05 in T-75 review.

The weekly audit (`.github/workflows/dependency-audit.yml`) runs `npm audit` over the backend with dev dependencies, and reported 5 moderate and 1 low through ESLint 8's tree (glob, rimraf, flat-cache). `multer@1.4.5-lts.2`, used by `backend/src/api/routes/upload.ts`, is deprecated by its authors for vulnerabilities fixed in 2.x.

## Build
- Move the backend to ESLint 10 with the flat config `backend/eslint.config.js` and the `typescript-eslint` package (replaces `@typescript-eslint/parser` and `@typescript-eslint/eslint-plugin`). Rules and severities are unchanged; `npm run lint` still lints `src` (specs included).
- Upgrade `multer` to 2.x and `@types/multer` to match. Keep the 5MB limit, the accepted types and the error envelope.
- Malformed multipart bodies (truncated, no boundary) must answer 400, not 500.
- No overrides and no audit ignores.
- CHANGELOG line.

## Tests
- Upload route: file over the limit refused, disallowed type refused, valid image accepted, malformed multipart gives a 4xx.
- `npm audit --audit-level=moderate` and `npm audit --omit=dev --audit-level=moderate` clean in `backend/`.
- Typecheck, lint (0 errors), backend suite.
