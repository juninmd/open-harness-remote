-- Time zone the schedule is read in. Existing routines stay NULL and keep running on the server's clock until somebody changes them.
ALTER TABLE harness_routines ADD COLUMN IF NOT EXISTS time_zone text;
