-- K16 reconciliation (additive). PR #90 (202611300070_training_outbox_scope)
-- and the Oracle line (202611300005_training_outbox_security) created the same
-- outbox functions independently. scripts/migrate.ts records whichever of the
-- two a database lacks as an audited equivalent (it is never executed there),
-- and this migration replaces every function with one unified definition:
-- the Oracle line's stricter body (eligibility in SQL, payload caps, scoped
-- notification insert) plus PR #90's case-transfer notices, extended for K10
-- registered transfers (offered to a PPSK). Signatures are unchanged.
-- Outbox claims may verify evidence without reading BLOBs or the full snapshot.
CREATE OR REPLACE FUNCTION public.staylink_outbox_claimed_case(p_outbox_id text)
RETURNS TABLE(id text, district text, scopes jsonb, review_status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  item public.training_reminder_outbox%ROWTYPE;
  submission public.synthetic_submissions%ROWTYPE;
  recipient public.users%ROWTYPE;
  representative public.company_representatives%ROWTYPE;
  transfer public.synthetic_case_transfers%ROWTYPE;
  submission_id text;
  saved_company text;
  active_role text;
  active_district text;
  moment timestamp;
  review_row record;
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  SELECT o.* INTO item FROM public.training_reminder_outbox o
    WHERE o.id = p_outbox_id AND o.status = 'SENDING'
      AND o."leaseUntil" > clock_timestamp() AT TIME ZONE 'UTC'
      AND o."draftId" IS NOT NULL AND o."draftVersion" IS NOT NULL;
  IF NOT FOUND THEN RETURN; END IF;
  IF item.kind IN ('CASE_CORRECTION', 'CASE_FIRST_PAYMENT', 'CASE_SECOND_PAYMENT',
    'CASE_LETTER', 'CASE_SKB_EXPIRY', 'CASE_CLOSED') THEN
    submission_id := item.context->>'submissionId';
  ELSIF item.kind IN ('TECH_PRE_DUE', 'TECH_OVERDUE', 'TECH_ESCALATE') THEN
    submission_id := item.context->>'submissionId';
    active_role := item.context->>'role';
    active_district := item.context->>'district';
    IF active_role IS NULL OR active_district IS NULL
      OR active_role NOT IN ('PERANCANG_BANDAR','KEJURUTERAAN','PPSK')
      OR (item.kind = 'TECH_ESCALATE') <> (active_role = 'PPSK') THEN RETURN; END IF;
  ELSIF item.kind = 'STAFF_CASE_TRANSFER' THEN
    -- PR #90 case-transfer notices; K10: a registered transfer is offered to a PPSK.
    SELECT t.submission_id,
      CASE WHEN t.phase = 'REGISTERED' THEN 'PPSK' ELSE 'PIC_KAWASAN' END
      INTO submission_id, active_role
      FROM public.synthetic_case_transfers t WHERE t.id = item.context->>'transferId';
  ELSE
    RETURN;
  END IF;

  SELECT u.* INTO recipient FROM public.users u
    WHERE u.id = item."recipientId" AND u.status = 'ACTIVE' AND u."emailVerified"
      AND lower(u.email) LIKE '%@example.test' FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  IF active_role IS NOT NULL THEN
    IF recipient.kind <> 'OFFICER' THEN RETURN; END IF;
    PERFORM 1 FROM public.user_role_assignments a
      WHERE a."userId" = recipient.id AND a."roleId" = active_role
      ORDER BY a.id FOR SHARE;
  ELSIF recipient.kind <> 'APPLICANT' OR recipient."identificationHash" IS NULL THEN
    RETURN;
  END IF;

  SELECT s.* INTO submission FROM public.synthetic_submissions s
    WHERE s.id = submission_id AND s."draftId" = item."draftId"
      AND s."draftVersion" = item."draftVersion" AND s."policyVersion" LIKE 'SYNTHETIC-%'
      AND NOT EXISTS (SELECT 1 FROM public.synthetic_submissions replacement
        WHERE replacement."previousId" = s.id AND replacement."draftId" = s."draftId")
    FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  district := submission.snapshot->>'districtId';
  IF district IS NULL OR district NOT IN ('SPU','SPT','SPS') THEN RETURN; END IF;
  IF active_role IS NULL AND submission."actorId" <> recipient.id THEN RETURN; END IF;
  IF active_role IS NOT NULL AND submission."actorId" = recipient.id THEN RETURN; END IF;
  IF item.kind = 'STAFF_CASE_TRANSFER' THEN
    SELECT t.* INTO transfer FROM public.synthetic_case_transfers t
      WHERE t.submission_id = submission.id ORDER BY t.version DESC LIMIT 1;
    IF NOT FOUND OR transfer.id IS DISTINCT FROM item.context->>'transferId' THEN RETURN; END IF;
    IF item.context->>'event' = 'OFFERED' AND transfer.status = 'PENDING'
      AND transfer.target_officer_id = recipient.id THEN
      active_district := transfer.target_district;
    ELSIF item.context->>'event' = 'ACCEPTED' AND transfer.status = 'ACCEPTED'
      AND transfer.source_officer_id = recipient.id THEN
      active_district := transfer.source_district;
    ELSE
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.target = submission.id
      AND a.action = 'SYNTHETIC_PORTAL_COMPLETION' AND a.outcome = 'SUCCESS'
      AND a.metadata->'command'->>'action' = 'CLOSE') THEN RETURN; END IF;
  ELSIF active_role IS NOT NULL AND active_district IS DISTINCT FROM district THEN
    RETURN;
  END IF;

  saved_company := submission.snapshot->>'companyId';
  IF submission.snapshot->>'capacity' = 'COMPANY' AND saved_company IS NOT NULL THEN
    -- Same company membership and document lock order as applicant submission.
    SELECT r.* INTO representative FROM public.company_representatives r
      WHERE r."companyId" = saved_company AND r."userId" = submission."actorId" FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM 1 FROM public.companies c WHERE c.id = saved_company AND c.status = 'ACTIVE' FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM 1 FROM public.delegation_documents d WHERE d.id = representative."verifiedDocumentId" FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
    moment := clock_timestamp() AT TIME ZONE 'UTC';
    IF representative.status <> 'VERIFIED' OR representative."startsAt" > moment
      OR (representative."endsAt" IS NOT NULL AND representative."endsAt" <= moment)
      OR saved_company !~* uuid_pattern
      OR representative.id IS DISTINCT FROM submission.snapshot->>'representativeId'
      OR representative."verifiedDocumentId" IS DISTINCT FROM submission.snapshot->'authorityProof'->>'id'
      THEN RETURN; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delegation_documents d
      WHERE d.id = representative."verifiedDocumentId" AND d."companyId" = saved_company
        AND d."representativeId" = representative.id AND d."authorityType" = representative."authorityType"
        AND d.version > 0 AND d.version::text = submission.snapshot->'authorityProof'->>'version'
        AND jsonb_typeof(submission.snapshot->'authorityProof'->'version') = 'number'
        AND d.sha256 = submission.snapshot->'authorityProof'->>'sha256' AND d.sha256 ~ '^[0-9a-f]{64}$'
        AND d."supersededAt" IS NULL AND d."revokedAt" IS NULL
        AND d."validFrom" <= moment AND (d."validUntil" IS NULL OR d."validUntil" > moment)
        AND d."mimeType" = 'application/pdf' AND d."byteSize" > 0
        AND d."scanStatus" = 'CLEAN' AND d."scanSha256" = d.sha256
        AND btrim(d."scanEngine") <> '' AND d."scanValidUntil" > moment
        AND d."scanLeaseToken" IS NULL AND d."scanLeaseExpiresAt" IS NULL
        AND octet_length(d.content) = d."byteSize" AND encode(sha256(d.content), 'hex') = d.sha256)
      THEN RETURN; END IF;
  ELSIF submission.snapshot->>'capacity' IS DISTINCT FROM 'INDIVIDUAL'
    OR submission.snapshot->'companyId' IS DISTINCT FROM 'null'::jsonb THEN
    RETURN;
  END IF;

  moment := clock_timestamp() AT TIME ZONE 'UTC';
  IF item."leaseUntil" <= moment OR (active_role IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.user_role_assignments a
    JOIN public.permissions p ON p."roleId" = a."roleId"
      AND p.action = CASE WHEN active_role IN ('PPSK','PIC_KAWASAN') THEN 'areas.read' ELSE 'profile' END
    WHERE a."userId" = recipient.id AND a."roleId" = active_role AND a."districtId" = active_district
      AND a.status = 'ACTIVE' AND a."startsAt" <= moment AND (a."endsAt" IS NULL OR a."endsAt" > moment)
  )) THEN RETURN; END IF;

  IF jsonb_typeof(submission.snapshot->'units') IS DISTINCT FROM 'array' THEN RETURN; END IF;
  IF jsonb_array_length(submission.snapshot->'units') NOT BETWEEN 1 AND 300 THEN RETURN; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', unit->'id', 'floorIds', unit->'floorIds')), '[]'::jsonb)
    INTO scopes FROM jsonb_array_elements(submission.snapshot->'units') AS units(unit);

  review_status := NULL;
  IF active_role IS NULL THEN
    IF jsonb_typeof(submission.snapshot->'floors') IS DISTINCT FROM 'array'
      OR jsonb_typeof(submission.snapshot->'evidence') IS DISTINCT FROM 'array' THEN RETURN; END IF;
    IF jsonb_array_length(submission.snapshot->'floors') = 0
      OR jsonb_array_length(submission.snapshot->'evidence') = 0 THEN RETURN; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(submission.snapshot->'units') AS u(value)
        WHERE jsonb_typeof(u.value->'unitLabel') IS DISTINCT FROM 'string')
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(submission.snapshot->'floors') AS f(value)
        WHERE jsonb_typeof(f.value->'floorLabel') IS DISTINCT FROM 'string'
          OR (f.value->>'id' ~* uuid_pattern) IS DISTINCT FROM true
          OR (f.value ? 'rooms' AND ((f.value->>'rooms' ~ '^[0-9]+$') IS DISTINCT FROM true
            OR jsonb_typeof(f.value->'rooms') IS DISTINCT FROM 'number'))
          OR (f.value ? 'beds' AND ((f.value->>'beds' ~ '^[0-9]+$') IS DISTINCT FROM true
            OR jsonb_typeof(f.value->'beds') IS DISTINCT FROM 'number'))
          OR (f.value ? 'workers' AND ((f.value->>'workers' ~ '^[0-9]+$') IS DISTINCT FROM true
            OR jsonb_typeof(f.value->'workers') IS DISTINCT FROM 'number')))
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(submission.snapshot->'evidence') AS e(value)
        WHERE (e.value->>'id' ~* uuid_pattern) IS DISTINCT FROM true
          OR (e.value->>'targetId' ~* uuid_pattern) IS DISTINCT FROM true
          OR (e.value->>'version' ~ '^[1-9][0-9]*$') IS DISTINCT FROM true
          OR jsonb_typeof(e.value->'version') IS DISTINCT FROM 'number'
          OR jsonb_typeof(e.value->'category') IS DISTINCT FROM 'string'
          OR (e.value->>'scope' IN ('DRAFT', 'UNIT', 'FLOOR')) IS DISTINCT FROM true
          OR e.value->>'scanStatus' IS DISTINCT FROM 'CLEAN'
          OR (e.value->>'verificationStatus' IN ('VERIFIED', 'UNVERIFIED')) IS DISTINCT FROM true)
      THEN RETURN; END IF;
    SELECT
      count(*) FILTER (WHERE a.action = 'SYNTHETIC_PORTAL_CORRECTION_REQUESTED') AS corrections,
      count(*) FILTER (WHERE a.action = 'SYNTHETIC_PORTAL_COMPLETE') AS completions,
      count(*) FILTER (WHERE a.action = 'SYNTHETIC_PORTAL_REGISTERED') AS registrations,
      min(a."actorId") FILTER (WHERE a.action = 'SYNTHETIC_PORTAL_COMPLETE') AS completer,
      min(a."actorId") FILTER (WHERE a.action = 'SYNTHETIC_PORTAL_REGISTERED') AS registrar
    INTO review_row FROM public.audit_logs a WHERE a.target = submission.id AND a.outcome = 'SUCCESS'
      AND a.action IN ('SYNTHETIC_PORTAL_CORRECTION_REQUESTED','SYNTHETIC_PORTAL_COMPLETE','SYNTHETIC_PORTAL_REGISTERED');
    IF review_row.corrections > 1 OR review_row.completions > 1 OR review_row.registrations > 1
      OR (review_row.corrections = 1 AND review_row.completions = 1)
      OR (review_row.registrations = 1 AND (review_row.completions <> 1
        OR review_row.completer IS NOT DISTINCT FROM review_row.registrar)) THEN RETURN; END IF;
    review_status := CASE WHEN review_row.registrations = 1 THEN 'REGISTERED'
      WHEN review_row.completions = 1 THEN 'COMPLETE'
      WHEN review_row.corrections = 1 THEN 'CORRECTION_REQUESTED' ELSE 'SUBMITTED' END;
  END IF;
  IF item.kind NOT IN ('CASE_FIRST_PAYMENT','CASE_CORRECTION') AND EXISTS (
    SELECT 1 FROM public.audit_logs a WHERE a.target=submission.id AND a.outcome='SUCCESS'
      AND a.action='SYNTHETIC_PORTAL_COMPLETION'
    HAVING count(*)>5000 OR sum(octet_length(a.metadata::text))>8388608
  ) THEN RETURN; END IF;
  id := submission.id;
  RETURN NEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.staylink_outbox_lock_appointment(p_outbox_id text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  item public.training_reminder_outbox%ROWTYPE;
BEGIN
  SELECT o.* INTO item FROM public.training_reminder_outbox o
    WHERE o.id = p_outbox_id AND o.kind = 'STAFF_APPOINTMENT' AND o.status = 'SENDING'
      AND o."leaseUntil" > clock_timestamp() AT TIME ZONE 'UTC';
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.users u WHERE u.id = item."recipientId" FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.user_role_assignments a
    WHERE a.id = item.context->>'appointmentId' AND a."userId" = item."recipientId" FOR SHARE;
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.staylink_outbox_lock_drafts(p_candidates text[])
RETURNS SETOF text LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT d.id FROM public.application_drafts d
   WHERE cardinality(p_candidates) BETWEEN 1 AND 25
     AND d.id = ANY(p_candidates)
     AND d.status = 'DRAFT'
     AND d."updatedAt" <= statement_timestamp() AT TIME ZONE 'UTC' - interval '60 days'
   ORDER BY d."updatedAt", d.id FOR UPDATE SKIP LOCKED
$$;

REVOKE ALL ON FUNCTION public.staylink_outbox_claimed_case(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.staylink_outbox_lock_appointment(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.staylink_outbox_lock_drafts(text[]) FROM PUBLIC;

-- The worker replays the case event stream without read access to audit_logs.
CREATE OR REPLACE FUNCTION public.staylink_outbox_claimed_events(p_outbox_id text)
RETURNS TABLE(id text, "actorId" text, "activeRole" text, action text,
  metadata jsonb, "createdAt" timestamp)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a.id, a."actorId", a."activeRole", a.action, a.metadata, a."createdAt"
  FROM public.staylink_outbox_claimed_case(p_outbox_id) scope
  JOIN public.training_reminder_outbox o ON o.id = p_outbox_id
  JOIN public.audit_logs a ON a.target = scope.id AND a.outcome = 'SUCCESS'
    AND (
      (o.kind = 'CASE_FIRST_PAYMENT'
        AND a.action IN ('SYNTHETIC_PORTAL_INVOICE_ISSUED', 'SYNTHETIC_PORTAL_INVOICE_SETTLED'))
      OR (o.kind IN ('CASE_SECOND_PAYMENT', 'CASE_LETTER', 'CASE_SKB_EXPIRY', 'CASE_CLOSED',
        'TECH_PRE_DUE', 'TECH_OVERDUE', 'TECH_ESCALATE') AND a.action = 'SYNTHETIC_PORTAL_COMPLETION')
    )
  ORDER BY CASE WHEN a.metadata->>'version' ~ '^[1-9][0-9]{0,4}$'
                THEN (a.metadata->>'version')::integer END, a.id
  LIMIT 5001
$$;

CREATE OR REPLACE FUNCTION public.staylink_outbox_record_run(p_queued integer)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  INSERT INTO public.audit_logs (id, action, outcome, metadata)
  SELECT gen_random_uuid()::text, 'SYNTHETIC_REMINDER_RUN',
    CASE WHEN p_queued IS NULL THEN 'FAILURE' ELSE 'SUCCESS' END,
    CASE WHEN p_queued IS NULL THEN jsonb_build_object('code', 'WORKER_FAILED')
      ELSE jsonb_build_object('queued', p_queued) END
  WHERE p_queued IS NULL OR p_queued BETWEEN 0 AND 25
$$;

CREATE OR REPLACE FUNCTION public.staylink_outbox_append_draft(p_id text, p_draft_id text, p_version integer)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH eligible AS (
    SELECT d.id, d.version, d."initiatedByUserId"
    FROM public.application_drafts d
    JOIN public.application_premises p ON p."draftId"=d.id
    JOIN public.users u ON u.id=d."initiatedByUserId"
    WHERE d.id=p_draft_id AND d.version=p_version AND d.status='DRAFT'
      AND d."updatedAt" <= clock_timestamp() AT TIME ZONE 'UTC' - interval '60 days'
      AND p."districtId" IN ('SPU','SPT','SPS')
      AND u.kind='APPLICANT' AND u.status='ACTIVE' AND u."emailVerified"
      AND lower(u.email) LIKE '%@example.test'
      AND NOT EXISTS (SELECT 1 FROM public.synthetic_submissions s WHERE s."draftId"=d.id)
      AND (d.capacity='INDIVIDUAL' OR (d.capacity='COMPANY' AND EXISTS (
        SELECT 1 FROM public.company_representatives r JOIN public.companies c ON c.id=r."companyId"
        WHERE r."userId"=d."initiatedByUserId" AND c.id=d."companyId" AND c.status='ACTIVE'
          AND r.status<>'REVOKED' AND r."startsAt"<=clock_timestamp() AT TIME ZONE 'UTC'
          AND (r."endsAt" IS NULL OR r."endsAt">clock_timestamp() AT TIME ZONE 'UTC')
      )))
    FOR UPDATE OF d SKIP LOCKED
  ), queued AS (
    INSERT INTO public.training_reminder_outbox
      (id,"draftId","draftVersion","recipientId","dedupeKey",source,"notifiedAt")
    SELECT p_id,id,version,"initiatedByUserId",'draft:'||id||':'||version,'SCHEDULE',clock_timestamp()
    FROM eligible ON CONFLICT ("dedupeKey") DO NOTHING
    RETURNING "draftId","draftVersion","recipientId",source
  ), notified AS (
    INSERT INTO public.notifications(id,"userId",type,title,message)
    SELECT gen_random_uuid()::text,"recipientId",'TRAINING_DRAFT_REMINDER',
           'Peringatan draf latihan STAYLink',
           'Draf latihan tiada aktiviti selama 60 hari. Log masuk untuk menyambung draf jika masih diperlukan.'
    FROM queued
  ), audited AS (
    INSERT INTO public.audit_logs (id,target,action,metadata)
    SELECT gen_random_uuid()::text,"draftId",'SYNTHETIC_DRAFT_REMINDER_QUEUED',
      jsonb_build_object('version',"draftVersion",'source',source)
    FROM queued RETURNING id
  )
  SELECT EXISTS (SELECT 1 FROM audited)
$$;

CREATE OR REPLACE FUNCTION public.staylink_outbox_notify(p_id text, p_title text, p_message text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH scoped AS (
    UPDATE public.training_reminder_outbox
    SET "notifiedAt"=clock_timestamp()
    WHERE id=p_id AND status='SENDING' AND "notifiedAt" IS NULL
      AND "leaseUntil">clock_timestamp() AT TIME ZONE 'UTC'
      AND kind<>'DRAFT_INACTIVE' AND length(p_title) BETWEEN 1 AND 160
      AND length(p_message) BETWEEN 1 AND 400
    RETURNING "recipientId",kind
  )
  INSERT INTO public.notifications(id,"userId",type,title,message)
  SELECT gen_random_uuid()::text,"recipientId",
    CASE WHEN kind='STAFF_APPOINTMENT' THEN 'TRAINING_STAFF_APPOINTMENT'
         WHEN kind='STAFF_CASE_TRANSFER' THEN 'TRAINING_CASE_TRANSFER'
         WHEN kind LIKE 'CASE_%' THEN 'TRAINING_CASE_REMINDER'
         ELSE 'TRAINING_TECHNICAL_REMINDER' END,
    p_title,p_message FROM scoped
$$;
REVOKE ALL ON FUNCTION public.staylink_outbox_notify(text,text,text) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.staylink_outbox_claimed_events(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.staylink_outbox_record_run(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.staylink_outbox_append_draft(text, text, integer) FROM PUBLIC;
