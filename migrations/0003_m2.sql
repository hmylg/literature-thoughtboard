ALTER TABLE cards ADD COLUMN title_font_size REAL NOT NULL DEFAULT 16 CHECK(title_font_size BETWEEN 12 AND 40);
ALTER TABLE regions ADD COLUMN label_font_size REAL NOT NULL DEFAULT 16 CHECK(label_font_size BETWEEN 12 AND 40);
ALTER TABLE edges ADD COLUMN label_visible INTEGER NOT NULL DEFAULT 1 CHECK(label_visible IN (0,1));
UPDATE preferences SET value_json=json_set(value_json,'$.library_columns','auto');

-- Persist only changed rows. Assets remain immutable and are retained for undo.
CREATE TABLE history_entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, command_id TEXT NOT NULL UNIQUE,
 label TEXT NOT NULL, delta_json TEXT NOT NULL CHECK(json_valid(delta_json)),
 applied INTEGER NOT NULL DEFAULT 1 CHECK(applied IN (0,1)),
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE history_state (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL DEFAULT 0);
INSERT INTO history_state(id) VALUES(1);
-- Tombstone revision clocks prevent stale commands succeeding after restoration.
CREATE TABLE entity_revisions (
 entity_table TEXT NOT NULL, entity_id TEXT NOT NULL, revision INTEGER NOT NULL,
 PRIMARY KEY(entity_table,entity_id)
);
PRAGMA user_version = 3;
