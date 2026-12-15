-- K21: recollection after a full-stage refund or reversal. Additive only.
-- Each recollection is a traceable replacement payment obligation recorded
-- as append-only events: ISSUED (PPSK) -> SETTLED or CANCELLED (KEWANGAN,
-- a different officer). The original invoice, receipt and adjustment rows
-- are never changed. Amounts are integer sen.
CREATE TABLE synthetic_recollection_entries (
  id text PRIMARY KEY,
  "recollectionId" text NOT NULL,
  "submissionId" text NOT NULL,
  stage integer NOT NULL CHECK (stage IN (1, 2)),
  "receiptId" text NOT NULL,
  "receiptEvent" text NOT NULL DEFAULT 'RECEIPT' CHECK ("receiptEvent" = 'RECEIPT'),
  event text NOT NULL CHECK (event IN ('ISSUED', 'SETTLED', 'CANCELLED')),
  "amountSen" integer NOT NULL CHECK ("amountSen" > 0),
  "actorId" text NOT NULL,
  "activeRole" text NOT NULL,
  reason text CHECK (reason IS NULL OR length(reason) BETWEEN 5 AND 500),
  "issuingDistrict" text CHECK ("issuingDistrict" IS NULL OR "issuingDistrict" IN ('SPU', 'SPT', 'SPS')),
  "expiresAt" timestamp(3),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT synthetic_recollection_issue_fields CHECK (
    (event = 'ISSUED') = ("expiresAt" IS NOT NULL AND "issuingDistrict" IS NOT NULL)
  ),
  CONSTRAINT synthetic_recollection_cancel_reason CHECK (event <> 'CANCELLED' OR reason IS NOT NULL),
  CONSTRAINT synthetic_recollection_event_key UNIQUE ("recollectionId", event),
  CONSTRAINT synthetic_recollection_submission_fk FOREIGN KEY ("submissionId") REFERENCES synthetic_submissions(id),
  CONSTRAINT synthetic_recollection_actor_fk FOREIGN KEY ("actorId") REFERENCES users(id),
  CONSTRAINT synthetic_recollection_receipt_fk FOREIGN KEY ("receiptId", "submissionId", "receiptEvent")
    REFERENCES synthetic_financial_entries(id, "submissionId", event)
);
CREATE INDEX synthetic_recollection_case_idx ON synthetic_recollection_entries ("submissionId", stage, "createdAt");

CREATE FUNCTION synthetic_recollection_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  issued synthetic_recollection_entries%ROWTYPE;
  reversed bigint;
  settled bigint;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'synthetic recollection entries are append-only' USING ERRCODE = '55000';
  END IF;
  -- Serialise every recollection change of the case.
  PERFORM 1 FROM synthetic_submissions WHERE id = NEW."submissionId" FOR UPDATE;
  IF NEW.event = 'ISSUED' THEN
    IF EXISTS (SELECT 1 FROM synthetic_recollection_entries o
               WHERE o."recollectionId" = NEW."recollectionId") THEN
      RAISE EXCEPTION 'recollection id already used' USING ERRCODE = '23505';
    END IF;
    IF EXISTS (SELECT 1 FROM synthetic_recollection_entries o
               WHERE o."submissionId" = NEW."submissionId" AND o.stage = NEW.stage AND o.event = 'ISSUED'
                 AND NOT EXISTS (SELECT 1 FROM synthetic_recollection_entries t
                                 WHERE t."recollectionId" = o."recollectionId" AND t.event <> 'ISSUED')) THEN
      RAISE EXCEPTION 'an open recollection already exists for this stage' USING ERRCODE = '23505';
    END IF;
    SELECT COALESCE(sum("amountSen"), 0) INTO reversed FROM synthetic_financial_adjustments
      WHERE "receiptId" = NEW."receiptId" AND event = 'REVERSAL';
    SELECT COALESCE(sum("amountSen"), 0) INTO settled FROM synthetic_recollection_entries
      WHERE "receiptId" = NEW."receiptId" AND event = 'SETTLED';
    IF NEW."amountSen" > reversed - settled THEN
      RAISE EXCEPTION 'recollection exceeds the reversed amount' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT * INTO issued FROM synthetic_recollection_entries
    WHERE "recollectionId" = NEW."recollectionId" AND event = 'ISSUED';
  IF NOT FOUND OR issued."submissionId" <> NEW."submissionId" OR issued.stage <> NEW.stage
     OR issued."receiptId" <> NEW."receiptId" OR issued."amountSen" <> NEW."amountSen" THEN
    RAISE EXCEPTION 'recollection settlement does not match its obligation' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM synthetic_recollection_entries t
             WHERE t."recollectionId" = NEW."recollectionId" AND t.event <> 'ISSUED') THEN
    RAISE EXCEPTION 'recollection already settled or cancelled' USING ERRCODE = '23505';
  END IF;
  IF issued."actorId" = NEW."actorId" THEN
    RAISE EXCEPTION 'recollection must be settled by a different officer' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER synthetic_recollection_guard
  BEFORE INSERT OR UPDATE OR DELETE ON synthetic_recollection_entries
  FOR EACH ROW EXECUTE FUNCTION synthetic_recollection_guard();
CREATE TRIGGER synthetic_recollection_no_truncate
  BEFORE TRUNCATE ON synthetic_recollection_entries
  FOR EACH STATEMENT EXECUTE FUNCTION synthetic_financial_entries_retain();
