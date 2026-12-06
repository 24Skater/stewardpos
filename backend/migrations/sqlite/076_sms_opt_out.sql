-- Counterpart to Postgres 079: clear the opt-outs the customer form made by saving with the consent box unticked;
-- STOP replies (twilio_stop) and other sources are kept.
DELETE FROM sms_consent WHERE status = 'opted_out' AND source = 'customer_form';

INSERT INTO schema_migrations (version, name) VALUES (76, '076_sms_opt_out');
