ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS work_branch text;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS github_pr_number integer;
ALTER TABLE harness_sessions ADD COLUMN IF NOT EXISTS github_pr_url text;
UPDATE harness_sessions SET work_branch = 'harness/' || left(replace(id::text, '-', ''), 8) WHERE work_branch IS NULL;
