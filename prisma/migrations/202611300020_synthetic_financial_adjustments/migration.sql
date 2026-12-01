ALTER TABLE synthetic_financial_entries ADD CONSTRAINT synthetic_financial_receipt_case_key UNIQUE (id, "submissionId", event);

CREATE TABLE synthetic_financial_adjustments (
  id text PRIMARY KEY,
  "receiptId" text NOT NULL,
  "receiptEvent" text NOT NULL DEFAULT 'RECEIPT' CHECK ("receiptEvent" = 'RECEIPT'),
  "submissionId" text NOT NULL,
  "requestId" text NOT NULL,
  step integer NOT NULL,
  "actorId" text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('REFUND', 'DISPUTE', 'ADJUSTMENT')),
  event text NOT NULL,
  "amountSen" integer NOT NULL CHECK ("amountSen" > 0),
  reason text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT synthetic_fin_adjustments_step_check CHECK (
    (step = 1 AND event = 'REQUESTED') OR (step = 2 AND event = 'REVIEWED')
    OR (step = 3 AND event IN ('REJECTED', 'REVERSAL'))
  ),
  CONSTRAINT synthetic_fin_adjustments_request_step_key UNIQUE ("submissionId", "requestId", step),
  CONSTRAINT synthetic_fin_adjustments_same_actor_key UNIQUE ("submissionId", "requestId", "actorId"),
  CONSTRAINT synthetic_fin_adjustments_submission_fk FOREIGN KEY ("submissionId") REFERENCES synthetic_submissions(id),
  CONSTRAINT synthetic_fin_adjustments_receipt_fk FOREIGN KEY ("receiptId", "submissionId", "receiptEvent") REFERENCES synthetic_financial_entries(id, "submissionId", event)
);
CREATE INDEX synthetic_fin_adjustments_submission_idx ON synthetic_financial_adjustments ("submissionId", "createdAt", id);
CREATE INDEX synthetic_fin_adjustments_receipt_idx ON synthetic_financial_adjustments ("receiptId");
CREATE TRIGGER synthetic_fin_adjustments_immutable
  BEFORE UPDATE OR DELETE ON synthetic_financial_adjustments
  FOR EACH ROW EXECUTE FUNCTION synthetic_financial_entries_retain();
CREATE TRIGGER synthetic_fin_adjustments_no_truncate
  BEFORE TRUNCATE ON synthetic_financial_adjustments
  FOR EACH STATEMENT EXECUTE FUNCTION synthetic_financial_entries_retain();
