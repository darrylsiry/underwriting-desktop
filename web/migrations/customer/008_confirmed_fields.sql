-- Values an underwriter checked and found right without changing them (UX-088): field path -> who and when.
-- A confirmed value settles its doubt the way a correction does, and the file records who vouched for it.
ALTER TABLE submissions ADD COLUMN confirmed_fields jsonb NOT NULL DEFAULT '{}';
