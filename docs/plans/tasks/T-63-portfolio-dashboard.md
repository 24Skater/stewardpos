# T-63 Portfolio dashboard across a person's organizations

Tier: sonnet. Review: Y (cross-org reads). Branch: feat/T-63-portfolio. Depends: T-62. Source: owner decision 12.

Like a domain registrar's list: one page shows every organization the person belongs to, with high-level figures (today's sales, open invoices, members, subscription state), and a click opens that organization to manage it on its own. Figures are read per org inside `runWithOrg` for each membership, never by a cross-org SQL query, and only for orgs where the person's role allows reports.

## Tests
Shows only the person's orgs; a role without reports sees the org but no figures; the numbers match each org's own dashboard.
