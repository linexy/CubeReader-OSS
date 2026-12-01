CREATE TABLE sync_metadata (
    singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
    sync_epoch TEXT NOT NULL,
    epoch_start_seq INTEGER NOT NULL CHECK(epoch_start_seq >= 0),
    protocol_version INTEGER NOT NULL CHECK(protocol_version = 1)
);
--> statement-breakpoint
CREATE TABLE books (
    id TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    author TEXT,
    language TEXT,
    identifier TEXT,
    publisher TEXT,
    file_path TEXT,
    file_size INTEGER NOT NULL CHECK(file_size >= 0),
    cover_path TEXT,
    cover_media_type TEXT,
    revision INTEGER NOT NULL CHECK(revision > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    CHECK(deleted_at IS NOT NULL OR file_path IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX idx_books_created_at ON books(created_at DESC);
--> statement-breakpoint
CREATE INDEX idx_books_deleted_at ON books(deleted_at);
--> statement-breakpoint
CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    name TEXT,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE reading_states (
    book_id TEXT PRIMARY KEY,
    cfi TEXT NOT NULL,
    chapter_href TEXT,
    section_index INTEGER,
    progress REAL NOT NULL CHECK(progress >= 0 AND progress <= 1),
    revision INTEGER NOT NULL CHECK(revision > 0),
    origin_device_id TEXT NOT NULL,
    client_updated_at INTEGER NOT NULL,
    server_updated_at INTEGER NOT NULL,
    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE annotations (
    id TEXT PRIMARY KEY,
    book_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('highlight', 'underline', 'wavy')),
    cfi TEXT NOT NULL,
    chapter_href TEXT,
    quote_exact TEXT NOT NULL,
    quote_prefix TEXT,
    quote_suffix TEXT,
    color TEXT NOT NULL,
    note TEXT,
    created_at INTEGER NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    kind_revision INTEGER NOT NULL CHECK(kind_revision > 0),
    color_revision INTEGER NOT NULL CHECK(color_revision > 0),
    note_revision INTEGER NOT NULL CHECK(note_revision > 0),
    deleted_at_revision INTEGER NOT NULL CHECK(deleted_at_revision > 0),
    origin_device_id TEXT NOT NULL,
    client_updated_at INTEGER NOT NULL,
    server_updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    CHECK(kind_revision <= revision AND color_revision <= revision
        AND note_revision <= revision AND deleted_at_revision <= revision),
    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE INDEX idx_annotations_book ON annotations(book_id);
--> statement-breakpoint
CREATE INDEX idx_annotations_book_active
    ON annotations(book_id) WHERE deleted_at IS NULL;
--> statement-breakpoint
CREATE TABLE recovery_items (
    id TEXT PRIMARY KEY,
    source_epoch TEXT NOT NULL,
    source_device_id TEXT NOT NULL,
    source_mutation_id TEXT,
    entity_type TEXT NOT NULL
        CHECK(entity_type IN ('reading_state', 'annotation')),
    entity_id TEXT NOT NULL,
    book_id TEXT NOT NULL,
    book_sha256 TEXT NOT NULL,
    reason_code TEXT NOT NULL,
    draft_json TEXT NOT NULL,
    canonical_json TEXT,
    recovery_hash TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    resolved_at INTEGER
);
--> statement-breakpoint
CREATE UNIQUE INDEX idx_recovery_source
    ON recovery_items(source_epoch, source_device_id, source_mutation_id)
    WHERE source_mutation_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX idx_recovery_open
    ON recovery_items(resolved_at, created_at DESC);
--> statement-breakpoint
CREATE TABLE sync_mutations (
    sync_epoch TEXT NOT NULL,
    mutation_id TEXT NOT NULL,
    device_id TEXT NOT NULL,
    entity_type TEXT NOT NULL
        CHECK(entity_type IN ('reading_state', 'annotation')),
    entity_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    status TEXT NOT NULL
        CHECK(status IN ('applied', 'noop', 'conflict', 'rejected')),
    applied_revision INTEGER,
    result_seq INTEGER,
    recovery_id TEXT,
    reason_code TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY(sync_epoch, mutation_id),
    FOREIGN KEY(recovery_id) REFERENCES recovery_items(id) ON DELETE RESTRICT
);
--> statement-breakpoint
CREATE TABLE sync_changes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    sync_epoch TEXT NOT NULL,
    entity_type TEXT NOT NULL
        CHECK(entity_type IN ('book', 'reading_state', 'annotation', 'recovery')),
    entity_id TEXT NOT NULL,
    entity_revision INTEGER NOT NULL CHECK(entity_revision > 0),
    operation TEXT NOT NULL CHECK(operation IN ('upsert', 'delete')),
    payload_json TEXT NOT NULL,
    server_updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_sync_changes_entity
    ON sync_changes(entity_type, entity_id, entity_revision);
--> statement-breakpoint
CREATE INDEX idx_sync_changes_epoch_seq
    ON sync_changes(sync_epoch, seq);
