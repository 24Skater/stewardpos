# T-53 Display stream cap

Tier: sonnet. Review: Y (hosted load). Branch: fix/T-53-display-stream-cap. Depends: T-52. Source: [V11-TENANCY.md](../V11-TENANCY.md) findings 5 and 15.

## Files
- `backend/src/services/displayHub.ts`: `subscribe` caps a display at `MAX_STREAMS_PER_DISPLAY` (2) open streams on this instance. Do not add a new map: count the matching `displayId` entries in the register's existing set. When a third stream connects, close the oldest, so a display that reconnects after a network drop is never locked out.
- Revocation is already handled by T-52 (#154, commit ffb5dd2): the keepalive re-checks the cached entitlement and ends the stream, and pairing and device tokens check access before redeeming a code or stamping last-used. Do not duplicate it here.
- One line: `// shortcut: the cap is per instance, not cluster-wide; upgrade if displays are load balanced across instances.`

## Tests
- A third stream for one display closes the oldest; the newest two keep receiving.
- Integration (Postgres, app role): while org A writes its own register's cart, a stream for org B's display re-reads only org B's `display_states` over two sync ticks. This proves the timers carry the display's org.

## Docs
`docs/guides/customer-display.md`: at most two live streams per paired display. CHANGELOG line.
