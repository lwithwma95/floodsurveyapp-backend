-- cadres.district_id / block_id were re-created as INT, but every other table
-- (districts, blocks, users, ...) keys these as VARCHAR(10) (e.g. '4008',
-- '40047'). The type mismatch made the JWT carry district_id/block_id as JS
-- numbers, which then failed strict-equality (===) lookups against the
-- string ids returned by /lookups/districts and /lookups/blocks on the
-- frontend -- showing the raw id instead of the resolved name. All existing
-- values already match a real districts/blocks row once cast, so this is a
-- safe type-only change.
ALTER TABLE cadres MODIFY COLUMN district_id VARCHAR(10) NULL;
ALTER TABLE cadres MODIFY COLUMN block_id VARCHAR(10) NULL;
