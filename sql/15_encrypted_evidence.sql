DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'ops.restricted_evidence'::regclass AND conname = 'restricted_evidence_envelope_check'
  ) THEN
    ALTER TABLE ops.restricted_evidence ADD CONSTRAINT restricted_evidence_envelope_check
      CHECK (detail ~ '^v1:[A-Za-z0-9+/]{38,}={0,2}$' AND (length(detail) - 3) % 4 = 0) NOT VALID;
  END IF;
END
$$;
