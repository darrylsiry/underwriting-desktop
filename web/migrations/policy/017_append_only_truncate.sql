-- CR-249: the append-only triggers in 008 fire per row, and Postgres fires no row trigger for a
-- TRUNCATE, so one statement could still empty an evidence table. A statement-level trigger on each
-- closes that, whatever role connects (by default the owner, which db/roles.sql can't restrict).
-- forbid_change() is 008's: "<table> is append-only: TRUNCATE is not allowed".
CREATE TRIGGER audit_events_no_truncate BEFORE TRUNCATE ON audit_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER gl_postings_no_truncate BEFORE TRUNCATE ON gl_postings FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER login_events_no_truncate BEFORE TRUNCATE ON login_events FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
