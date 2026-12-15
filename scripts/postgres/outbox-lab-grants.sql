-- Upgrade the dedicated PostgreSQL privilege lab. Use the database owner.
\set ON_ERROR_STOP on
SELECT current_database() = 'staylink_issue58_p0privileges_test'
   AND current_user = 'stl_p0_owner'
   AND inet_server_addr() IN ('127.0.0.1'::inet, '::1'::inet) AS safe
\gset
\if :safe
\else
  \echo 'Requires the loopback PostgreSQL privilege lab and its owner.'
  \quit 3
\endif

BEGIN;
-- PostgreSQL grants TEMPORARY through PUBLIC by default. Individual revocation
-- cannot remove an inherited grant. This database is dedicated to privilege tests.
REVOKE TEMPORARY ON DATABASE staylink_issue58_p0privileges_test FROM PUBLIC, stl_p0_outbox_worker;
REVOKE CREATE ON DATABASE staylink_issue58_p0privileges_test FROM stl_p0_outbox_worker;
REVOKE ALL ON public.users, public.user_role_assignments, public.roles,
  public.permissions, public.application_drafts, public.application_premises,
  public.companies, public.company_representatives, public.delegation_documents,
  public.application_documents, public.synthetic_submissions, public.audit_logs,
  public.training_reminder_outbox, public.notifications FROM stl_p0_outbox_worker;
REVOKE SELECT ("identificationHash") ON public.users FROM stl_p0_outbox_worker;
REVOKE SELECT (id) ON public.notifications FROM stl_p0_outbox_worker;
REVOKE UPDATE ("notifiedAt") ON public.training_reminder_outbox FROM stl_p0_outbox_worker;
REVOKE EXECUTE ON FUNCTION public.staylink_lock_outbox_case(text,text,text)
  FROM stl_p0_outbox_worker;

GRANT USAGE ON SCHEMA public TO stl_p0_outbox_worker;
GRANT SELECT ON public.training_reminder_outbox TO stl_p0_outbox_worker;
GRANT UPDATE (status, attempts, "leaseUntil", "lastError", "availableAt", "sentAt")
  ON public.training_reminder_outbox TO stl_p0_outbox_worker;
GRANT SELECT (id, email, kind, status, "emailVerified")
  ON public.users TO stl_p0_outbox_worker;
GRANT SELECT (id,version,"initiatedByUserId","companyId",capacity,status,"updatedAt")
  ON public.application_drafts TO stl_p0_outbox_worker;
GRANT SELECT ("draftId","districtId") ON public.application_premises TO stl_p0_outbox_worker;
GRANT SELECT ("draftId") ON public.synthetic_submissions TO stl_p0_outbox_worker;
GRANT SELECT ("companyId","userId",status,"startsAt","endsAt")
  ON public.company_representatives TO stl_p0_outbox_worker;
GRANT SELECT (id,status) ON public.companies TO stl_p0_outbox_worker;
GRANT SELECT (id,"userId",status,"startsAt","endsAt")
  ON public.user_role_assignments TO stl_p0_outbox_worker;
GRANT EXECUTE ON FUNCTION public.staylink_lock_outbox_drafts(text[]),
  public.staylink_outbox_claimed_case(text), public.staylink_outbox_claimed_events(text),
  public.staylink_outbox_lock_appointment(text), public.staylink_outbox_append_draft(text,text,integer),
  public.staylink_outbox_notify(text,text,text), public.staylink_outbox_record_run(integer)
  TO stl_p0_outbox_worker;
COMMIT;
