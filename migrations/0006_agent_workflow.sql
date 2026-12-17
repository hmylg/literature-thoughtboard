-- Local identity and observed tool requests are not research content or undoable.
CREATE TABLE IF NOT EXISTS library_metadata (
 key TEXT PRIMARY KEY, value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_activity (
 name TEXT PRIMARY KEY, last_seen TEXT NOT NULL, last_tool TEXT NOT NULL,
 server_version TEXT NOT NULL
);
PRAGMA user_version=6;
