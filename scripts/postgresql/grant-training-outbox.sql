\set ON_ERROR_STOP on
BEGIN;
GRANT USAGE ON SCHEMA public TO :"worker_role";
GRANT SELECT ON public.training_reminder_outbox TO :"worker_role";
GRANT UPDATE (status, "leaseUntil", attempts, "availableAt", "lastError", "sentAt")
  ON public.training_reminder_outbox TO :"worker_role";
GRANT SELECT (id, version, "initiatedByUserId", "companyId", capacity, status, "updatedAt")
  ON public.application_drafts TO :"worker_role";
GRANT SELECT ("draftId", "districtId") ON public.application_premises TO :"worker_role";
GRANT SELECT ("draftId") ON public.synthetic_submissions TO :"worker_role";
GRANT SELECT (id, email, kind, status, "emailVerified") ON public.users TO :"worker_role";
GRANT SELECT ("companyId", "userId", status, "startsAt", "endsAt")
  ON public.company_representatives TO :"worker_role";
GRANT SELECT (id, status) ON public.companies TO :"worker_role";
GRANT SELECT (id, "userId", "roleId", "districtId", status, "startsAt", "endsAt")
  ON public.user_role_assignments TO :"worker_role";
GRANT SELECT (id) ON public.roles TO :"worker_role";
GRANT SELECT ("roleId", action) ON public.permissions TO :"worker_role";
REVOKE UPDATE ("notifiedAt") ON public.training_reminder_outbox FROM :"worker_role";
REVOKE INSERT (id, "userId", type, title, message, "createdAt") ON public.notifications FROM :"worker_role";
GRANT EXECUTE ON FUNCTION
  public.staylink_outbox_notify(text,text,text),
  public.staylink_outbox_claimed_case(text), public.staylink_outbox_claimed_events(text),
  public.staylink_outbox_lock_appointment(text), public.staylink_outbox_lock_drafts(text[]),
  public.staylink_outbox_record_run(integer), public.staylink_outbox_append_draft(text, text, integer)
  TO :"worker_role";
COMMIT;
