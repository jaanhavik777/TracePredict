CREATE INDEX IF NOT EXISTS ops_cases_resolved_history ON ops.cases(team_id, resolved_at DESC)
  WHERE status = 'RESOLVED';

ALTER TABLE ops.deliveries ADD COLUMN IF NOT EXISTS grouped BOOLEAN;
GRANT SELECT (grouped, available_at) ON ops.deliveries TO tracepredict_ops;
CREATE INDEX IF NOT EXISTS ops_delivery_source_recent ON ops.deliveries(team_id, source_id, received_at DESC, delivery_id DESC);

CREATE TABLE IF NOT EXISTS ops.delivery_rejections (
  rejection_id UUID PRIMARY KEY,
  team_id UUID NOT NULL,
  source_id UUID NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('INVALID_PAYLOAD', 'WRONG_REPOSITORY', 'WRONG_SERVICE', 'EVENT_ID_CONFLICT')),
  received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (source_id, team_id) REFERENCES ops.sources(source_id, team_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS ops_rejections_source_recent
  ON ops.delivery_rejections(team_id, source_id, received_at DESC, rejection_id DESC);
CREATE INDEX IF NOT EXISTS ops_rejections_expiry ON ops.delivery_rejections(received_at);
ALTER TABLE ops.delivery_rejections ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON ops.delivery_rejections TO tracepredict_ops;
DROP POLICY IF EXISTS diagnostic_read ON ops.delivery_rejections;
CREATE POLICY diagnostic_read ON ops.delivery_rejections FOR SELECT
  USING (ops.access(team_id) IN ('ADMIN', 'LEAD'));

CREATE OR REPLACE FUNCTION ops.replay_failed_delivery(target_team UUID, target_source UUID, target_delivery UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF coalesce(ops.access(target_team), '') NOT IN ('ADMIN', 'LEAD') THEN
    RETURN FALSE;
  END IF;
  UPDATE ops.deliveries d SET status = 'QUEUED', available_at = clock_timestamp(), attempts = 0, failure_code = NULL
  FROM ops.sources s WHERE d.team_id = target_team AND d.source_id = target_source
    AND d.delivery_id = target_delivery AND d.status = 'FAILED' AND d.payload IS NOT NULL
    AND s.team_id = d.team_id AND s.source_id = d.source_id AND s.enabled;
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION ops.replay_failed_delivery(UUID, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.replay_failed_delivery(UUID, UUID, UUID) TO tracepredict_ops;
