CREATE TABLE reading_time_segments (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  book_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL CHECK (duration_ms > 0 AND duration_ms <= 30000)
);
--> statement-breakpoint
CREATE INDEX reading_time_book ON reading_time_segments(book_id);
