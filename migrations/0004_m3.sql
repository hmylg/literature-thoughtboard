ALTER TABLE regions ADD COLUMN origin_id TEXT;
ALTER TABLE edges ADD COLUMN origin_id TEXT;
ALTER TABLE edges ADD COLUMN source_arrow INTEGER NOT NULL DEFAULT 0 CHECK(source_arrow IN (0,1));
ALTER TABLE edges ADD COLUMN source_side TEXT NOT NULL DEFAULT 'right' CHECK(source_side IN ('top','right','bottom','left'));
ALTER TABLE edges ADD COLUMN target_side TEXT NOT NULL DEFAULT 'left' CHECK(target_side IN ('top','right','bottom','left'));
-- directed remains the target-end arrow flag for older clients/history.
PRAGMA user_version = 4;
