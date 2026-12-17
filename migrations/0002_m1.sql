-- Additive migration: never rewrite v1 IDs, coordinates, content or relations.
ALTER TABLE bibliography ADD COLUMN publication_date TEXT NOT NULL DEFAULT '';
ALTER TABLE bibliography ADD COLUMN venue TEXT NOT NULL DEFAULT '';
ALTER TABLE bibliography ADD COLUMN url TEXT NOT NULL DEFAULT '';
ALTER TABLE bibliography ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE bibliography ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json));
ALTER TABLE bibliography ADD COLUMN parse_confidence REAL;
ALTER TABLE regions ADD COLUMN fill_visible INTEGER NOT NULL DEFAULT 1 CHECK(fill_visible IN (0,1));
ALTER TABLE regions ADD COLUMN fill_opacity REAL NOT NULL DEFAULT 0.08 CHECK(fill_opacity BETWEEN 0 AND 1);
ALTER TABLE regions ADD COLUMN border_visible INTEGER NOT NULL DEFAULT 1 CHECK(border_visible IN (0,1));
ALTER TABLE regions ADD COLUMN label_visible INTEGER NOT NULL DEFAULT 1 CHECK(label_visible IN (0,1));
CREATE TABLE preferences (
 id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 1,
 value_json TEXT NOT NULL CHECK(json_valid(value_json))
);
INSERT INTO preferences VALUES(1,1,'{"sidebar_width":280,"sidebar_open":true,"active_board":null,"brush_radius":26}');
-- Existing linked references remain visible in the initial board collection.
INSERT OR IGNORE INTO board_reference_selection(board_id,reference_id)
 SELECT c.board_id,r.reference_id FROM card_references r JOIN cards c ON c.id=r.card_id;
PRAGMA user_version = 2;
