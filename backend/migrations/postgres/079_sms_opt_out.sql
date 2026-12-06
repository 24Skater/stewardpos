-- SMS is opt-out for informational texts. The customer form used to write an opted_out row for every customer saved
-- with the consent box unticked, so those rows are not real opt-outs. Delete them; keep STOP replies (twilio_stop)
-- and any other source. The migrator connects as the owner, which bypasses row-level security, so the DELETE spans
-- every org. Running it again deletes nothing more.
DELETE FROM sms_consent WHERE status = 'opted_out' AND source = 'customer_form';

INSERT INTO schema_migrations (version, name) VALUES (79, '079_sms_opt_out')
ON CONFLICT (version) DO NOTHING;
