-- CR-249: the append-only triggers in 004 fire per row, and Postgres fires no row trigger for a
-- TRUNCATE, so one statement could still empty the rating log or the rate-table audit. A
-- statement-level trigger on each closes that, whatever role connects (by default the owner,
-- which db/roles.sql can't restrict). forbid_change() is 004's.
CREATE TRIGGER rating_log_no_truncate BEFORE TRUNCATE ON rating_log FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER rate_table_audit_no_truncate BEFORE TRUNCATE ON rate_table_audit FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
