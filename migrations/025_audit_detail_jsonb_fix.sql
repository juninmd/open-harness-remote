-- Repair audit rows written by the old string ::jsonb binding as JSONB string values.
-- Only strings that decode to a JSON object or array are converted; anything else stays untouched.
DO $$
DECLARE
  entry record;
BEGIN
  FOR entry IN
    SELECT id, detail #>> '{}' AS text
    FROM harness_audit_log
    WHERE jsonb_typeof(detail) = 'string'
  LOOP
    CONTINUE WHEN entry.text !~ '^[[:space:]]*[\[{]';
    BEGIN
      UPDATE harness_audit_log SET detail = entry.text::jsonb WHERE id = entry.id;
    EXCEPTION WHEN others THEN
      NULL;
    END;
  END LOOP;
END $$;
