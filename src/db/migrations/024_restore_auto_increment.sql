-- Restore AUTO_INCREMENT lost in the live-data dump.
--
-- Symptom
-- -------
-- POST /api/surveys returned 500. Reproduced exactly:
--     ER_DUP_ENTRY - Duplicate entry '0' for key 'surveys.PRIMARY'
--
-- Cause
-- -----
-- The dump restored `surveys.survey_id` as the PRIMARY KEY but WITHOUT its
-- AUTO_INCREMENT attribute. Every INSERT that does not name survey_id therefore
-- tries to insert 0. The first such insert succeeded (nothing held 0 yet) and
-- every one after it collided with that row.
--
-- This is why exactly one row was sitting on survey_id = 0: a genuine survey
-- (member 040003584826, Afruja Rahman, submitted 2026-08-05 11:52:20) that the
-- app accepted before the collisions started. It is real data and is renumbered
-- below rather than deleted.
--
-- users.user_id and roles.role_id lost the same attribute. Neither has a row on
-- 0 yet, so neither has failed — but the next INSERT into either would start
-- the identical cycle. Creating a district/block admin would 500 the same way.
--
-- members.member_id, cadres.id, bank_details.id and banks.bank_id survived this
-- dump intact and are left alone.

-- ---------------------------------------------------------------------------
-- 1. Move the survey stranded on id 0 to the end of the sequence.
-- ---------------------------------------------------------------------------
-- Do this BEFORE adding AUTO_INCREMENT. With the default sql_mode (i.e. without
-- NO_AUTO_VALUE_ON_ZERO) the ALTER below would renumber that row itself, to a
-- value we do not choose and cannot predict from the file. Doing it explicitly
-- keeps the new id visible and reviewable.
--
-- Nothing references survey_id as a foreign key — this schema joins on
-- member_code / shg_code — so renumbering is safe.
SET @next := (SELECT IFNULL(MAX(survey_id), 0) + 1 FROM surveys WHERE survey_id <> 0);
SET @sql := IF((SELECT COUNT(*) FROM surveys WHERE survey_id = 0) > 0,
  CONCAT('UPDATE surveys SET survey_id = ', @next, ' WHERE survey_id = 0'), 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ---------------------------------------------------------------------------
-- 2. Restore AUTO_INCREMENT.
-- ---------------------------------------------------------------------------
SET @sql := IF((SELECT EXTRA FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='surveys' AND COLUMN_NAME='survey_id') <> 'auto_increment',
  'ALTER TABLE surveys MODIFY survey_id INT NOT NULL AUTO_INCREMENT', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT EXTRA FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='users' AND COLUMN_NAME='user_id') <> 'auto_increment',
  'ALTER TABLE users MODIFY user_id INT NOT NULL AUTO_INCREMENT', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := IF((SELECT EXTRA FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='roles' AND COLUMN_NAME='role_id') <> 'auto_increment',
  'ALTER TABLE roles MODIFY role_id INT NOT NULL AUTO_INCREMENT', 'DO 0');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- ---------------------------------------------------------------------------
-- 3. Point each counter past the highest existing id.
-- ---------------------------------------------------------------------------
-- InnoDB normally derives this from MAX(id) on open, but setting it explicitly
-- makes the intent obvious and survives a restart mid-way through this file.
SET @sql := CONCAT('ALTER TABLE surveys AUTO_INCREMENT = ', (SELECT IFNULL(MAX(survey_id), 0) + 1 FROM surveys));
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := CONCAT('ALTER TABLE users AUTO_INCREMENT = ', (SELECT IFNULL(MAX(user_id), 0) + 1 FROM users));
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @sql := CONCAT('ALTER TABLE roles AUTO_INCREMENT = ', (SELECT IFNULL(MAX(role_id), 0) + 1 FROM roles));
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
