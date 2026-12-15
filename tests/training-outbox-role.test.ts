import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { randomUUID } from "node:crypto";
import { expect, test, vi } from "vitest";
import { db, encrypt } from "../apps/api/src/core.js";
import {
  deliverTrainingReminders,
  scheduleTrainingReminders,
} from "../apps/api/src/training-reminders.js";

const workerUrl = process.env.STAYLINK_OUTBOX_ROLE_TEST_URL;

// The wrapper creates a physical login with no inherited grants in the isolated fixture.
test.skipIf(!workerUrl)(
  "restricts the physical outbox worker to claimed events and notification delivery",
  async () => {
    const worker = new PrismaClient({
      adapter: new PrismaPg({ connectionString: workerUrl }),
    });
    const original = process.env.STAYLINK_SYNTHETIC_REMINDERS;
    process.env.STAYLINK_SYNTHETIC_REMINDERS = "true";
    try {
      const [owner] = await db.$queryRaw<
        { role: string }[]
      >`SELECT current_user::text AS role`;
      const [login] = await worker.$queryRaw<
        { role: string; user: string }[]
      >`SELECT current_user::text AS role, session_user::text AS user`;
      expect(login.role).toMatch(/^staylink_proof_[a-f0-9]+$/);
      expect(login.role).not.toBe(owner.role);
      expect(login.role).toBe(login.user);
      await expect(
        worker.$queryRaw`SELECT content FROM public.delegation_documents LIMIT 0`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        worker.$queryRaw`SELECT content FROM public.bkt_attachments LIMIT 0`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        worker.$queryRaw`SELECT snapshot FROM public.synthetic_submissions LIMIT 0`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        worker.$queryRaw`SELECT metadata FROM public.audit_logs LIMIT 0`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        worker.$queryRaw`SELECT "passwordHash" FROM public.users LIMIT 0`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        worker.$executeRaw`UPDATE public.users SET status = 'ACTIVE' WHERE false`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        worker.$executeRaw`UPDATE public.training_reminder_outbox SET "recipientId" = '' WHERE false`,
      ).rejects.toThrow(/permission denied/i);
      // K15 (from PR #88): no temporary DDL, no schema DDL, no role switching.
      await expect(
        worker.$executeRaw`CREATE TEMPORARY TABLE staylink_probe (id integer)`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        worker.$executeRaw`CREATE TABLE public.staylink_probe (id integer)`,
      ).rejects.toThrow(/permission denied/i);
      await expect(
        worker.$executeRawUnsafe(`SET ROLE ${owner.role}`),
      ).rejects.toThrow(/permission denied/i);
      const [attributes] = await worker.$queryRaw<{ elevated: boolean; member: boolean }[]>`
        SELECT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls) AS elevated,
          EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid) AS member
        FROM pg_roles r WHERE rolname = current_user`;
      expect(attributes).toEqual({ elevated: false, member: false });

      const recipient = await db.user.create({
        data: {
          name: "Penguji outbox latihan",
          email: `outbox-${randomUUID()}@example.test`,
          phone: "040000000",
          kind: "APPLICANT",
          status: "ACTIVE",
          emailVerified: true,
          identificationHash: randomUUID(),
          identificationEncrypted: encrypt("LATIHAN"),
          identificationMasked: "***",
        },
      });
      const makeDraft = async (stale: boolean) =>
        db.applicationDraft.create({
          data: {
            initiatedByUserId: recipient.id,
            capacity: "INDIVIDUAL",
            officialApplicantUserId: recipient.id,
            initiatorSnapshot: {},
            applicantSnapshot: {},
            updatedAt: stale
              ? new Date(Date.now() - 61 * 86400_000)
              : new Date(),
            premises: { create: { districtId: "SPU" } },
          },
        });
      const staleDraft = await makeDraft(true);
      const caseDraft = await makeDraft(false);
      const invoiceDraft = await makeDraft(false);
      const unitId = randomUUID();
      const floorId = randomUUID();
      const submit = (draft: typeof caseDraft) =>
        db.syntheticSubmission.create({
          data: {
            draftId: draft.id,
            draftVersion: draft.version,
            key: randomUUID(),
            actorId: recipient.id,
            declarationVersion: "SYNTHETIC-FIXTURE",
            policyVersion: "SYNTHETIC-FIXTURE",
            snapshot: {
              districtId: "SPU",
              companyId: null,
              capacity: "INDIVIDUAL",
              floors: [{ id: floorId, floorLabel: "Aras latihan" }],
              units: [
                { id: unitId, unitLabel: "Unit latihan", floorIds: [floorId] },
              ],
              evidence: [
                {
                  id: randomUUID(),
                  targetId: draft.id,
                  category: "LATIHAN",
                  version: 1,
                  scope: "DRAFT",
                  scanStatus: "CLEAN",
                  verificationStatus: "UNVERIFIED",
                },
              ],
            },
          },
        });
      const submission = await submit(caseDraft);
      const invoiceCase = await submit(invoiceDraft);
      const reminder = await db.trainingReminderOutbox.create({
        data: {
          draftId: caseDraft.id,
          draftVersion: caseDraft.version,
          recipientId: recipient.id,
          kind: "CASE_CORRECTION",
          context: { submissionId: submission.id },
          source: "SCHEDULE",
          dedupeKey: randomUUID(),
        },
      });
      await db.auditLog.create({
        data: {
          target: submission.id,
          action: "SYNTHETIC_PORTAL_CORRECTION_REQUESTED",
          actorId: recipient.id,
        },
      });
      const invoiceId = randomUUID();
      await db.auditLog.createMany({
        data: [
          {
            target: invoiceCase.id,
            action: "SYNTHETIC_PORTAL_COMPLETE",
            actorId: randomUUID(),
          },
          {
            target: invoiceCase.id,
            action: "SYNTHETIC_PORTAL_REGISTERED",
            actorId: randomUUID(),
          },
          {
            target: invoiceCase.id,
            action: "SYNTHETIC_PORTAL_INVOICE_ISSUED",
            metadata: {
              id: invoiceId,
              caseId: invoiceCase.id,
              submissionId: invoiceCase.id,
              officialReference: `SYNTHETIC-${invoiceCase.id}`,
              unitIds: [unitId],
              amountSen: 5000,
              currency: "MYR",
              expiresAt: Date.now() - 60_000,
            },
          },
        ],
      });
      await db.trainingReminderOutbox.create({
        data: {
          draftId: invoiceDraft.id,
          draftVersion: invoiceDraft.version,
          recipientId: recipient.id,
          kind: "CASE_FIRST_PAYMENT",
          context: { submissionId: invoiceCase.id, reference: invoiceId },
          source: "SCHEDULE",
          dedupeKey: randomUUID(),
        },
      });
      await expect(
        worker.$queryRaw`SELECT id FROM public.staylink_outbox_claimed_case(${reminder.id}::text)`,
      ).resolves.toEqual([]);
      await expect(
        worker.$queryRaw`SELECT id FROM public.staylink_outbox_claimed_events(${reminder.id}::text)`,
      ).resolves.toEqual([]);

      expect(await scheduleTrainingReminders(worker)).toBe(1);
      const mail = vi.fn<Parameters<typeof deliverTrainingReminders>[0]>(
        async () => {},
      );
      await Promise.all([
        deliverTrainingReminders(mail, worker),
        deliverTrainingReminders(mail, worker),
      ]);
      expect(mail.mock.calls.map(([message]) => message.to)).toEqual(
        Array(3).fill(recipient.email),
      );
      expect(
        new Set(mail.mock.calls.map(([message]) => message.messageId)).size,
      ).toBe(3);
      expect(mail.mock.calls.map(([message]) => message.subject)).toContain(
        "Invois pertama latihan belum diselesaikan",
      );
      expect(
        await db.trainingReminderOutbox.count({
          where: { recipientId: recipient.id, status: "SENT" },
        }),
      ).toBe(3);
      expect(
        await db.auditLog.count({
          where: {
            target: staleDraft.id,
            action: "SYNTHETIC_DRAFT_REMINDER_QUEUED",
          },
        }),
      ).toBe(1);
      await worker.$executeRaw`SELECT public.staylink_outbox_record_run(1::integer)`;
      await expect(
        worker.$queryRaw`SELECT id FROM public.staylink_outbox_claimed_case(${reminder.id}::text)`,
      ).resolves.toEqual([]);
    } finally {
      if (original === undefined)
        delete process.env.STAYLINK_SYNTHETIC_REMINDERS;
      else process.env.STAYLINK_SYNTHETIC_REMINDERS = original;
      await worker.$disconnect();
      await db.$disconnect();
    }
  },
);
