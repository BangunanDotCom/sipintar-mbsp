CREATE TABLE synthetic_case_transfers (
  id text PRIMARY KEY,
  submission_id text NOT NULL REFERENCES synthetic_submissions(id),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 100),
  source_district text NOT NULL CHECK (source_district IN ('SPU','SPT','SPS')),
  target_district text NOT NULL CHECK (target_district IN ('SPU','SPT','SPS')),
  source_officer_id text REFERENCES users(id),
  target_officer_id text NOT NULL REFERENCES users(id),
  requested_by text NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','ACCEPTED','REJECTED')),
  requested_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at timestamp(3),
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 400),
  decision_reason text CHECK (length(decision_reason) BETWEEN 5 AND 400),
  CHECK (target_officer_id <> requested_by AND source_officer_id IS DISTINCT FROM target_officer_id),
  CHECK ((status='PENDING') = (resolved_at IS NULL AND decision_reason IS NULL)),
  CHECK ((resolved_at IS NULL) = (decision_reason IS NULL)),
  UNIQUE (submission_id, version)
);

CREATE UNIQUE INDEX synthetic_case_transfer_one_pending
  ON synthetic_case_transfers(submission_id) WHERE status='PENDING';
CREATE INDEX synthetic_case_transfer_target_idx
  ON synthetic_case_transfers(target_officer_id,target_district,requested_at DESC);
CREATE INDEX synthetic_case_transfer_source_idx
  ON synthetic_case_transfers(source_district,requested_at DESC);
