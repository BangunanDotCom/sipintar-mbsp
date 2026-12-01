CREATE TABLE bkt_attachments (
  id text PRIMARY KEY,
  "submissionId" text NOT NULL REFERENCES synthetic_submissions(id),
  slot integer NOT NULL CHECK (slot BETWEEN 1 AND 5),
  version integer NOT NULL CHECK (version > 0),
  "fileName" text NOT NULL,
  "mimeType" text NOT NULL CHECK ("mimeType" = 'application/pdf'),
  content bytea NOT NULL,
  "byteSize" integer NOT NULL CHECK ("byteSize" BETWEEN 8 AND 2097152),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  "uploadedBy" text NOT NULL,
  "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "supersededAt" timestamp(3),
  "scanStatus" text NOT NULL DEFAULT 'PENDING' CHECK ("scanStatus" IN ('PENDING','SCANNING','CLEAN','FAILED','INFECTED')),
  "scanEngine" text,
  "scanSha256" text,
  "scanValidUntil" timestamp(3),
  "scanLeaseToken" text,
  "scanLeaseExpiresAt" timestamp(3),
  UNIQUE ("submissionId", slot, version),
  UNIQUE ("submissionId", id),
  CHECK (octet_length(content) = "byteSize"),
  CHECK (encode(sha256(content), 'hex') = sha256),
  CHECK (("scanStatus" = 'SCANNING') = ("scanLeaseToken" IS NOT NULL AND "scanLeaseExpiresAt" IS NOT NULL)),
  CHECK ("scanStatus" <> 'CLEAN' OR ("scanSha256" IS NOT NULL AND "scanSha256" = sha256 AND "scanValidUntil" IS NOT NULL AND "scanEngine" IS NOT NULL AND length(trim("scanEngine")) > 0))
);
CREATE UNIQUE INDEX bkt_current_slot_idx ON bkt_attachments ("submissionId", slot) WHERE "supersededAt" IS NULL;
CREATE INDEX bkt_scan_queue_idx ON bkt_attachments ("scanStatus", "createdAt") WHERE "supersededAt" IS NULL;

CREATE TABLE bkt_paper_attachments (
  "submissionId" text NOT NULL,
  "paperVersion" integer NOT NULL CHECK ("paperVersion" > 0),
  "attachmentId" text NOT NULL,
  PRIMARY KEY ("submissionId", "paperVersion", "attachmentId"),
  FOREIGN KEY ("submissionId", "attachmentId") REFERENCES bkt_attachments ("submissionId", id)
);

CREATE FUNCTION bkt_immutable_attachment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'BKT attachment history is retained';
  END IF;
  IF (NEW.id, NEW."submissionId", NEW.slot, NEW.version, NEW."fileName", NEW."mimeType",
      NEW.content, NEW."byteSize", NEW.sha256, NEW."uploadedBy", NEW."createdAt")
      IS DISTINCT FROM (OLD.id, OLD."submissionId", OLD.slot, OLD.version, OLD."fileName", OLD."mimeType",
      OLD.content, OLD."byteSize", OLD.sha256, OLD."uploadedBy", OLD."createdAt")
    OR (OLD."supersededAt" IS NOT NULL AND NEW."supersededAt" IS DISTINCT FROM OLD."supersededAt") THEN
    RAISE EXCEPTION 'BKT immutable evidence identity';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER bkt_attachment_immutable BEFORE UPDATE OR DELETE ON bkt_attachments
  FOR EACH ROW EXECUTE FUNCTION bkt_immutable_attachment();
CREATE TRIGGER bkt_attachment_no_truncate BEFORE TRUNCATE ON bkt_attachments
  FOR EACH STATEMENT EXECUTE FUNCTION bkt_immutable_attachment();
CREATE FUNCTION bkt_immutable_paper_binding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'BKT paper bindings are immutable';
END;
$$;
CREATE TRIGGER bkt_paper_binding_immutable BEFORE UPDATE OR DELETE ON bkt_paper_attachments
  FOR EACH ROW EXECUTE FUNCTION bkt_immutable_paper_binding();
CREATE TRIGGER bkt_paper_binding_no_truncate BEFORE TRUNCATE ON bkt_paper_attachments
  FOR EACH STATEMENT EXECUTE FUNCTION bkt_immutable_paper_binding();
