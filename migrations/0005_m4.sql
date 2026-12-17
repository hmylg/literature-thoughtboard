-- Project collections are shared by all canvases. Preserve old selections for
-- historical undo migration; new commands use workspace_reference_selection.
CREATE TABLE workspace_reference_selection (
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 reference_id TEXT NOT NULL REFERENCES bibliography(id),
 PRIMARY KEY(workspace_id,reference_id)
);
INSERT OR IGNORE INTO workspace_reference_selection
 SELECT b.workspace_id,s.reference_id FROM board_reference_selection s JOIN boards b ON b.id=s.board_id;
ALTER TABLE cards ADD COLUMN title_content_json TEXT CHECK(title_content_json IS NULL OR json_valid(title_content_json));
-- Grants are controlled by the desktop, excluded from content undo, and checked
-- on every agent request. An absent grant means no access.
CREATE TABLE agent_access (
 workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
 mode TEXT NOT NULL CHECK(mode IN ('read','write'))
);
CREATE TABLE agent_access_state (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 1);
INSERT INTO agent_access_state(id) VALUES(1);
CREATE TABLE operation_workspaces (
 seq INTEGER NOT NULL REFERENCES operations(seq), workspace_id TEXT NOT NULL,
 PRIMARY KEY(seq,workspace_id)
);
CREATE INDEX operation_workspaces_scope ON operation_workspaces(workspace_id,seq);
PRAGMA user_version=5;
