-- T-62d: a one-time hand-off moves a signed-in person from one of their orgs' hosts to another's without
-- putting a session token in a URL. Only the SHA-256 of the code is stored. The row names the org it is for,
-- the users row there and the identity that row belonged to when the code was issued; the redeem route
-- spends it once, atomically, and re-checks all three. identity_id has no foreign key on purpose: the app
-- role holds no privilege on identities (T-62a), and this column is only ever compared, never joined.
CREATE TABLE session_handoffs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  org_id UUID NOT NULL DEFAULT current_setting('app.org_id')::uuid REFERENCES organizations(id),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  identity_id UUID NOT NULL,
  -- The identity's session version when the code was issued: a password change, reset or lockout since then voids it.
  session_version INTEGER NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ
);
CREATE INDEX idx_session_handoffs_org ON session_handoffs (org_id, user_id);

ALTER TABLE session_handoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE session_handoffs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON session_handoffs FOR ALL
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

INSERT INTO schema_migrations (version, name) VALUES (73, '073_session_handoffs')
ON CONFLICT (version) DO NOTHING;
