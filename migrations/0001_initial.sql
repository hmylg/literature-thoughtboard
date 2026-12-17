CREATE TABLE workspaces (
 id TEXT PRIMARY KEY, name TEXT NOT NULL CHECK(length(trim(name))>0), revision INTEGER NOT NULL DEFAULT 1,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE boards (
 id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL REFERENCES workspaces(id), name TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE bibliography (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, authors_json TEXT NOT NULL CHECK(json_valid(authors_json)),
 year INTEGER, doi TEXT, raw_citation TEXT NOT NULL DEFAULT '', metadata_status TEXT NOT NULL DEFAULT 'unverified'
 CHECK(metadata_status IN ('unverified','verified')), metadata_source TEXT NOT NULL DEFAULT 'manual',
 revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE cards (
 id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id), title TEXT NOT NULL,
 content_json TEXT NOT NULL CHECK(json_valid(content_json)), plain_text TEXT NOT NULL,
 editor_schema_version INTEGER NOT NULL DEFAULT 1, x REAL NOT NULL, y REAL NOT NULL,
 width REAL NOT NULL CHECK(width>=200), height REAL NOT NULL CHECK(height>=140), revision INTEGER NOT NULL DEFAULT 1,
 origin_id TEXT, updated_by TEXT NOT NULL DEFAULT 'user', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(id,board_id)
);
CREATE TABLE card_references (
 card_id TEXT NOT NULL REFERENCES cards(id), reference_id TEXT NOT NULL REFERENCES bibliography(id),
 source_locator_id TEXT, role TEXT, note TEXT NOT NULL DEFAULT '', PRIMARY KEY(card_id,reference_id)
);
CREATE TABLE board_reference_selection (
 board_id TEXT NOT NULL REFERENCES boards(id), reference_id TEXT NOT NULL REFERENCES bibliography(id), PRIMARY KEY(board_id,reference_id)
);
CREATE TABLE regions (
 id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id), name TEXT NOT NULL,
 description TEXT NOT NULL DEFAULT '', path TEXT NOT NULL, geometry_version INTEGER NOT NULL DEFAULT 1,
 color TEXT NOT NULL DEFAULT '#2c7c74', revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(id,board_id)
);
CREATE TABLE region_memberships (
 region_id TEXT NOT NULL, card_id TEXT NOT NULL, board_id TEXT NOT NULL,
 source TEXT NOT NULL DEFAULT 'manual_include' CHECK(source IN ('brush_auto','manual_include','manual_exclude')),
 PRIMARY KEY(region_id,card_id), FOREIGN KEY(region_id,board_id) REFERENCES regions(id,board_id),
 FOREIGN KEY(card_id,board_id) REFERENCES cards(id,board_id)
);
CREATE TABLE edges (
 id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id), source_id TEXT NOT NULL, target_id TEXT NOT NULL,
 bullets_json TEXT NOT NULL CHECK(json_valid(bullets_json)), detail TEXT NOT NULL DEFAULT '', directed INTEGER NOT NULL DEFAULT 1,
 revision INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(source_id,board_id) REFERENCES cards(id,board_id), FOREIGN KEY(target_id,board_id) REFERENCES cards(id,board_id)
);
CREATE TABLE assets (
 id TEXT PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE, mime TEXT NOT NULL, relative_path TEXT NOT NULL UNIQUE,
 byte_length INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL
);
CREATE TABLE asset_usages (
 card_id TEXT NOT NULL REFERENCES cards(id), block_id TEXT NOT NULL, asset_id TEXT NOT NULL REFERENCES assets(id),
 crop_json TEXT NOT NULL CHECK(json_valid(crop_json)), width REAL NOT NULL, alt TEXT NOT NULL, PRIMARY KEY(card_id,block_id)
);
-- Durable audit foundation; inverse execution and 20-step undo are delivered in M2.
CREATE TABLE operations (
 seq INTEGER PRIMARY KEY AUTOINCREMENT, command_id TEXT NOT NULL UNIQUE, actor TEXT NOT NULL, entity_id TEXT NOT NULL,
 kind TEXT NOT NULL, request_json TEXT NOT NULL, before_json TEXT, after_json TEXT NOT NULL, result_json TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX cards_board_idx ON cards(board_id);
CREATE INDEX operations_entity_idx ON operations(entity_id,seq);
CREATE INDEX references_card_idx ON card_references(reference_id,card_id);
PRAGMA user_version = 1;
