CREATE TABLE synthetic_reopen_links (
  "submissionId" text PRIMARY KEY REFERENCES synthetic_submissions(id),
  "successorDraftId" text NOT NULL UNIQUE REFERENCES application_drafts(id),
  "approvedAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE FUNCTION synthetic_reopen_links_retain() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Reopen links are append-only' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER synthetic_reopen_links_immutable
  BEFORE UPDATE OR DELETE ON synthetic_reopen_links
  FOR EACH ROW EXECUTE FUNCTION synthetic_reopen_links_retain();

CREATE TRIGGER synthetic_reopen_links_no_truncate
  BEFORE TRUNCATE ON synthetic_reopen_links
  FOR EACH STATEMENT EXECUTE FUNCTION synthetic_reopen_links_retain();
