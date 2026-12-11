-- CR-256: audit_events only grows, and its one index (entity_type, entity_id, id) serves none of
-- its other regular reads, which scanned and sorted the whole table: the desk's recent activity
-- (by actor, newest first), the Audit page (a time range, newest first) and one action's events
-- (by correlation id, for GET /api/gl/journals/{journal_no}). Building an index rewrites no row,
-- so the append-only triggers don't fire.
CREATE INDEX audit_events_time ON audit_events (occurred_at DESC, id DESC);
CREATE INDEX audit_events_actor ON audit_events (actor, occurred_at DESC, id DESC);
CREATE INDEX audit_events_correlation ON audit_events (correlation_id);
