-- K11: durable, structured invoice versions (additive; synthetic only).
-- Each stage keeps its original invoice and every reissue as immutable rows.
-- The only permitted change is a one-way void of an unsettled version; the
-- replacement references the voided version it supersedes. Amounts are
-- integer sen. The append-only synthetic_financial_entries journal is
-- unchanged and remains the single receipt per stage.
CREATE TABLE synthetic_invoice_versions (
  "invoiceId" text PRIMARY KEY,
  "submissionId" text NOT NULL REFERENCES synthetic_submissions(id),
  stage integer NOT NULL CHECK (stage IN (1, 2)),
  version integer NOT NULL CHECK (version BETWEEN 1 AND 50),
  "amountSen" integer NOT NULL CHECK ("amountSen" > 0),
  currency text NOT NULL DEFAULT 'MYR' CHECK (currency = 'MYR'),
  "replacesInvoiceId" text UNIQUE REFERENCES synthetic_invoice_versions("invoiceId"),
  "issuedAt" timestamp(3) NOT NULL,
  "expiresAt" timestamp(3),
  "issuedBy" text,
  source text NOT NULL CHECK (source IN ('LIVE', 'BACKFILL')),
  "voidedAt" timestamp(3),
  "voidedBy" text,
  "voidReason" text CHECK ("voidReason" IS NULL OR length("voidReason") BETWEEN 5 AND 500),
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT synthetic_invoice_versions_chain_check
    CHECK ((version = 1) = ("replacesInvoiceId" IS NULL)),
  CONSTRAINT synthetic_invoice_versions_void_check
    CHECK (("voidedAt" IS NULL) = ("voidReason" IS NULL)),
  CONSTRAINT synthetic_invoice_versions_version_key UNIQUE ("submissionId", stage, version)
);
-- One active (non-void) invoice per stage, including under concurrency.
CREATE UNIQUE INDEX synthetic_invoice_versions_active_key
  ON synthetic_invoice_versions ("submissionId", stage) WHERE "voidedAt" IS NULL;

CREATE FUNCTION synthetic_invoice_versions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  previous synthetic_invoice_versions%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."voidedAt" IS NOT NULL AND NEW.source <> 'BACKFILL' THEN
      RAISE EXCEPTION 'A new invoice version cannot be inserted as void' USING ERRCODE = '23514';
    END IF;
    IF NEW.version > 1 THEN
      SELECT * INTO previous FROM synthetic_invoice_versions
        WHERE "invoiceId" = NEW."replacesInvoiceId" FOR UPDATE;
      IF NOT FOUND OR previous."submissionId" <> NEW."submissionId"
         OR previous.stage <> NEW.stage OR previous.version <> NEW.version - 1
         OR previous."voidedAt" IS NULL OR previous."amountSen" <> NEW."amountSen" THEN
        RAISE EXCEPTION 'A replacement invoice must supersede the voided previous version'
          USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD."voidedAt" IS NULL AND NEW."voidedAt" IS NOT NULL
       AND (to_jsonb(NEW) - '{voidedAt,voidedBy,voidReason}'::text[])
         = (to_jsonb(OLD) - '{voidedAt,voidedBy,voidReason}'::text[]) THEN
      IF EXISTS (SELECT 1 FROM synthetic_financial_entries
                 WHERE "invoiceId" = OLD."invoiceId" AND event = 'RECEIPT') THEN
        RAISE EXCEPTION 'A settled invoice cannot be voided' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'Synthetic invoice versions are append-only' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER synthetic_invoice_versions_guard
  BEFORE INSERT OR UPDATE OR DELETE ON synthetic_invoice_versions
  FOR EACH ROW EXECUTE FUNCTION synthetic_invoice_versions_guard();
CREATE TRIGGER synthetic_invoice_versions_no_truncate
  BEFORE TRUNCATE ON synthetic_invoice_versions
  FOR EACH STATEMENT EXECUTE FUNCTION synthetic_financial_entries_retain();

-- No settlement against a void or unknown version once a stage has versions.
-- FOR SHARE serialises with a concurrent void of the same version.
CREATE FUNCTION synthetic_invoice_receipt_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  target synthetic_invoice_versions%ROWTYPE;
BEGIN
  IF NEW.event <> 'RECEIPT' THEN RETURN NEW; END IF;
  SELECT * INTO target FROM synthetic_invoice_versions
    WHERE "invoiceId" = NEW."invoiceId" FOR SHARE;
  IF FOUND THEN
    IF target."voidedAt" IS NOT NULL OR target."submissionId" <> NEW."submissionId"
       OR target.stage <> NEW.stage OR target."amountSen" <> NEW."amountSen" THEN
      RAISE EXCEPTION 'Receipt does not match an active invoice version' USING ERRCODE = '23514';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM synthetic_invoice_versions
                WHERE "submissionId" = NEW."submissionId" AND stage = NEW.stage) THEN
    RAISE EXCEPTION 'Receipt names an unknown invoice version' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER synthetic_invoice_receipt_guard
  BEFORE INSERT ON synthetic_financial_entries
  FOR EACH ROW EXECUTE FUNCTION synthetic_invoice_receipt_guard();
