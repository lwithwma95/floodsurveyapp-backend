-- cadres.member_code was BIGINT, which silently strips the leading zero that
-- every real member_code carries (members.member_code is VARCHAR(20), e.g.
-- '040034492453') -- so every cadre row inserted so far lost its prefix.
-- Widen the column to match members.member_code's format, then backfill the
-- missing zero on existing rows.
ALTER TABLE cadres MODIFY COLUMN member_code VARCHAR(20) NOT NULL;

UPDATE cadres
SET member_code = CONCAT('0', member_code)
WHERE CHAR_LENGTH(member_code) = 11;
