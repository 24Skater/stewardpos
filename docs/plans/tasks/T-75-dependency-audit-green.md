# T-75 Dependency audit green

Tier: sonnet. Review: Y (security). Branch: fix/T-75-dependency-audit. Depends: none. Source: owner choice 2026-12-05.

The CI job "Dependency audit (advisory)" (`pnpm audit --audit-level=moderate`) fails on every run. On main it reports DOMPurify below 3.5.0 (one high, one moderate: SAFE_FOR_TEMPLATES bypasses GHSA-hrxw-jjj6-2g2j and GHSA-qm7q-q8h9-jg8q), pulled in by `jspdf@4.2.1` and `jspdf-autotable@5.0.9`, plus one low finding and one ignored moderate.

## Build
- Clear every finding at moderate or above: upgrade `jspdf` and `jspdf-autotable` if a release uses DOMPurify 3.5.0 or later, otherwise add a pnpm override pinning `dompurify` to `>=3.5.0`.
- Overrides: the existing `pnpm.overrides` and `pnpm.auditConfig` in `package.json` are ignored by pnpm 10 and later (they move to `pnpm-workspace.yaml`). Check the pnpm version CI and the Dockerfile use (`pnpm@9`) and put overrides where that version reads them; if both versions must work, say how.
- Review the ignored advisory in `auditConfig`: keep it only if it still does not apply, with a one-line reason.
- Run the backend audit too (`npm audit --omit=dev` in `backend/`) and fix anything moderate or above.
- If the audit is clean, decide whether the CI job should stop being advisory; report the choice.
- CHANGELOG line. No app behaviour change: generated PDFs (invoices, quotes, receipts) must look the same.

## Tests
- `pnpm audit --audit-level=moderate` passes locally and in CI.
- PDF tests pass; generate one invoice PDF before and after and compare page count and text.
- Full frontend and backend suites, typecheck, lint, Docker build in CI.
