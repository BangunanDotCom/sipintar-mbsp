import { syntheticCompletionOpen } from "./synthetic-store/gates.js";
import { syntheticTransaction, syntheticAuth } from "./synthetic-store/registry.js";
import {
  syntheticAuthorizedDraft,
} from "./synthetic-store/delegation.js";
import { bindBktPaperAttachments, bktAttachmentsEnabled, registerBktAttachments } from "./synthetic-bkt-attachments.js";
import { enqueueCompletionReminders } from "./training-case-reminders.js";
import { syntheticRecordOverlay, recordAction, reopenDecision, exceptionalReopenRequest, exceptionalReopenReview, exceptionalReopenDecision, exceptionalReopenRole } from "./synthetic-record-overlay.js";
import { createReopenedDraft, getReopenSuccessor } from "./synthetic-record-reopen.js";
import { trainingRemindersEnabled } from "./training-reminders.js";
import { enqueueTechnicalReminders } from "./training-technical-reminders.js";
import { reconcileSyntheticLedger } from "./synthetic-financial-reconciliation.js";
import { technicalConsolidation, overdueTechnicalDepartments } from "../../../packages/shared/src/synthetic-technical-consolidation.js";
import { stateFor, assertCompletionAppendBudget } from "./synthetic-completion-journal.js";
import { recordSyntheticFinancialEntry } from "./synthetic-financial-journal.js";
import { recordInvoiceVersion, reconcileInvoiceVersions } from "./synthetic-invoice-versions.js";
import { trainingLetterPdf, unicodeTrainingPdf, trainingPdfDigest, UnsupportedTrainingGlyph } from "./synthetic-letter-pdf.js";
import {
  completionEvent as eventName,
  completionProvider as provider,
  unicodeLetterTemplate,
} from "../../../packages/shared/src/synthetic-completion-contract.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { caseDistrict } from "./synthetic-review-routing.js";
import { completionData } from "./synthetic-store/completion.js";
import { asCore } from "./synthetic-store/pg-only.js";
import type { SyntheticCoreTx } from "./synthetic-store/types.js";
import {
  applyCompletion,
  expiredDecisionScopes,
  completionHistoryLimit,
  canActOnCompletion,
  completionCommand,
  completionRoles,
  type CompletionRole,
} from "../../../packages/shared/src/synthetic-completion.js";
import { applicant } from "./application-drafts.js";
import { authorize, fail, session } from "./auth.js";
import { denyAuthority, withAuthorityDenialAudit } from "./synthetic-authority-denial.js";
import type { AuthSession } from "./auth-repository.js";
import { firstPaymentSettled } from "./synthetic-portal-billing.js";
import { syntheticPaymentStanding } from "./synthetic-financial-adjustments.js";
import {
  lockSyntheticReview,
  loadSyntheticReview,
  syntheticReviewOfficer,
} from "./synthetic-portal-review.js";
import { lockSyntheticApplicantSession } from "./synthetic-portal-session.js";
import { requireSyntheticSnapshotAuthority } from "./synthetic-submissions.js";
import { verifyMockCallback } from "./synthetic-billing.js";
import { syntheticFinanceOfficer } from "./synthetic-finance-officer.js";
import { syntheticWaiversAwaitingDecision, waiverApproverRole } from "./synthetic-financial-adjustments.js";

const uuid = z.uuid();
const identityMap = z.strictObject({
  PERANCANG_BANDAR: uuid,
  KEJURUTERAAN: uuid,
  URUS_SETIA_JK: uuid,
  PEGAWAI_PENANDATANGAN: uuid,
  KEWANGAN: uuid,
  REKOD: uuid,
  // K21/K22: optional synthetic authority appointments (older kits omit them).
  PEGAWAI_KEWANGAN_KANAN: uuid.optional(),
  PENGARAH_BANGUNAN: uuid.optional(),
});
const edit = z.strictObject({
  version: z.number().int().nonnegative(),
  command: completionCommand,
});
const idParam = z.strictObject({ id: uuid });
const letterParam = z.strictObject({
  id: uuid,
  number: z.coerce.number().int().positive().max(completionHistoryLimit),
});
type Tx = SyntheticCoreTx;
// Calls into modules owned by other groups that still take a Prisma
// transaction. Each is an Oracle parity gap and fails closed (501) on Oracle.
type Scope = { unitId: string; floorId: string };
type Case = {
  scopes: Scope[];
  unitLabel: Map<string, string>;
  floorLabel: Map<string, string>;
};

function inventory(
  snapshot: Awaited<ReturnType<typeof loadSyntheticReview>>["snapshot"],
): Case {
  return {
    scopes: snapshot.units.flatMap((u) =>
      u.floorIds.map((floorId) => ({ unitId: u.id, floorId })),
    ),
    unitLabel: new Map(snapshot.units.map((u) => [u.id, u.unitLabel])),
    floorLabel: new Map(snapshot.floors.map((f) => [f.id, f.floorLabel])),
  };
}


export function completionConfig(env = process.env) {
  if (
    env.STAYLINK_SYNTHETIC_COMPLETION !== "true" ||
    !["development", "test"].includes(env.NODE_ENV ?? "")
  )
    return null;
  let assignments: z.infer<typeof identityMap>;
  try {
    assignments = identityMap.parse(
      JSON.parse(env.STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS ?? ""),
    );
  } catch {
    throw Error("Konfigurasi enam pelantikan latihan berasingan diperlukan.");
  }
  const officerIds = [
    ...Object.values(assignments).filter((id) => id !== undefined),
    env.STAYLINK_SYNTHETIC_PIC_ID,
    env.STAYLINK_SYNTHETIC_SUPERVISOR_ID,
  ];
  const district = z
    .enum(["SPU", "SPT", "SPS"])
    .parse(env.STAYLINK_SYNTHETIC_DISTRICT);
  if (
    officerIds.some((id) => !uuid.safeParse(id).success) ||
    new Set(officerIds).size !== officerIds.length
  )
    throw Error("Identiti latihan mesti berasingan.");
  const raw = env.STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN;
  if (raw !== undefined && !/^[1-9]\d{0,6}$/.test(raw))
    throw Error("Fi unit kedua latihan mesti integer sen yang sah.");
  const callbackKey = env.STAYLINK_SYNTHETIC_CALLBACK_KEY;
  if (!callbackKey || !/^[0-9a-f]{64}$/.test(callbackKey))
    throw Error("Kunci callback latihan diperlukan.");
  return {
    assignments,
    district,
    feeSen: raw === undefined ? null : Number(raw),
    secret: Buffer.from(callbackKey, "hex"),
  };
}

type Actor = { userId: string; role: CompletionRole };
type Config = NonNullable<ReturnType<typeof completionConfig>>;
type State = Awaited<ReturnType<typeof stateFor>>;

export async function syntheticCompletionRoutes(portal: FastifyInstance) {
  // Registered only by the PostgreSQL synthetic portal gate.
  if (!syntheticCompletionOpen()) return;
  const config = completionConfig();
  if (!config) return;
  await portal.register(async (api) => registerCompletion(api, config));
}

function registerCompletion(api: FastifyInstance, config: Config) {
  const { assignments, district, feeSen, secret } = config;
  const bktEnabled = process.env.STAYLINK_SYNTHETIC_BKT === "true";
  const recordsEnabled = process.env.STAYLINK_SYNTHETIC_RECORDS === "true";
  const reopenEnabled = recordsEnabled && process.env.STAYLINK_SYNTHETIC_REOPEN === "true";
  async function assigned(req: FastifyRequest) {
    const officer = await authorize(req, "profile", syntheticAuth());
    const role = z.enum(completionRoles).safeParse(officer.activeRole);
    if (
      !role.success ||
      officer.userId !== assignments[role.data] ||
      !officer.assignments.some((item) => item.districtId === district)
    )
      fail(404, "Tiada pelantikan latihan dalam skop ini.");
    return { officer, role: role.data };
  }

  async function lockedRow(tx: Tx, id: string, area?: string, forWrite = true) {
    const data = completionData(tx);
    if (forWrite) await data.submissions.lock(id);
    const row = await data.submissions.active(id);
    if (!row || (area && (await caseDistrict(tx, id)) !== area))
      fail(404, "Serahan latihan tidak ditemui.");
    await requireSyntheticSnapshotAuthority(tx, row);
    const { snapshot, state } = await loadSyntheticReview(tx, row);
    if (state.status !== "REGISTERED")
      fail(404, "Serahan latihan belum tersedia.");
    return { ...inventory(snapshot), row };
  }

  async function assignedCase(tx: Tx, req: FastifyRequest, id: string) {
    const { officer, role } = await assigned(req);
    await tx.lockPortalSession(officer, role, district);
    const record = await lockedRow(tx, id, district);
    if (record.row.actorId === officer.userId)
      fail(404, "Serahan latihan tidak ditemui.");
    return { record, operator: officer, actor: { userId: officer.userId, role } };
  }

  if (bktAttachmentsEnabled()) registerBktAttachments(api, async (raw, req, id, write) => {
    const tx = asCore(raw);
    const initial = await session(req, true, syntheticAuth());
    const manager = initial.activeRole === "PIC_KAWASAN" || initial.activeRole === "PPSK"
      ? await syntheticReviewOfficer(req)
      : null;
    if (manager && manager.district !== district) fail(404, "Lampiran BKT latihan tidak ditemui.");
    if (manager) {
      const {snapshot,state:review} = await lockSyntheticReview(tx,id,manager,{forWrite:write});
      const state = await stateFor(tx,id,inventory(snapshot).scopes);
      if (!state.bkt || review.status !== "REGISTERED")
        fail(404,"Lampiran BKT latihan tidak ditemui.");
      return { state,actor:{role:manager.role,userId:manager.operator.userId},
        recheck:()=>tx.lockPortalSession(manager.operator,manager.role,district) };
    }
    const {record, operator, actor} = await assignedCase(tx,req,id);
    const state = await stateFor(tx,id,record.scopes);
    if (!state.bkt || (["PERANCANG_BANDAR","KEJURUTERAAN"].includes(actor.role)
      && !state.referral?.departments.some((department)=>department===actor.role)))
      fail(404,"Lampiran BKT latihan tidak ditemui.");
    return {state,actor,recheck:()=>tx.lockPortalSession(operator,actor.role,district)};
  });

  async function mutate(
    tx: Tx,
    id: string,
    state: State,
    scopes: Scope[],
    actor: Actor,
    command: z.infer<typeof completionCommand>,
  ) {
    if (
      !canActOnCompletion(
        actor.role,
        command.action,
        actor.userId === provider && command.action === "SETTLE_SECOND",
      )
    )
      fail(403, "Peranan tidak dibenarkan untuk tindakan ini.");
    const timestamp = Date.now();
    const firstPaid =
      ["REFER", "RECEIVE_BKT"].includes(command.action) && (await firstPaymentSettled(tx, id));
    // F-10 / K14 closure eligibility: pending adjustments or waivers block
    // closure; a fully reversed stage needs recollection or an approved
    // waiver; a partial reversal leaves a valid net settlement. The standing
    // is kept in the closure metadata.
    let financialStanding: Awaited<ReturnType<typeof syntheticPaymentStanding>>["closureRecord"] | undefined;
    if (command.action === "CLOSE") {
      const standing = await syntheticPaymentStanding(tx, id);
      if (standing.pending)
        fail(409, "Pelarasan kewangan belum selesai. Pegawai Kewangan dan PPSK perlu menyelesaikannya sebelum penutupan.");
      if (standing.unresolvedFullReversal.length)
        fail(409, `Bayaran peringkat ${standing.unresolvedFullReversal.join(" dan ")} telah dibalikkan sepenuhnya. Kutipan semula atau pengecualian kewangan yang diluluskan diperlukan sebelum penutupan.`);
      financialStanding = standing.closureRecord;
    }
    const invoiceId =
      command.action === "ISSUE_SECOND" ? randomUUID() : undefined;
    let result: ReturnType<typeof applyCompletion>;
    try {
      result = applyCompletion(state, command, {
        ...actor,
        actorId: actor.userId,
        scopes,
        now: timestamp,
        firstPaid,
        feeSen,
        invoiceId,
      });
    } catch (error) {
      fail(
        409,
        error instanceof Error ? error.message : "Peralihan latihan tidak sah.",
      );
    }
    if (result.changed) {
      if ((command.action === "ISSUE_SECOND" || command.action === "SETTLE_SECOND") && result.state.invoice) {
        const invoice = result.state.invoice;
        if (command.action === "ISSUE_SECOND")
          await recordInvoiceVersion(tx, {
            submissionId: id, invoiceId: invoice.id, stage: 2,
            amountSen: invoice.amountSen, expiresAt: null, issuedBy: actor.userId,
            issuingDistrict: district,
          });
        await recordSyntheticFinancialEntry(tx, {
          submissionId:id, invoiceId:invoice.id, stage:2,
          event:command.action === "ISSUE_SECOND" ? "INVOICE" : "RECEIPT",
          amountSen:invoice.amountSen,
        });
      }
      const metadata: Prisma.InputJsonValue = {
        version: result.state.version,
        timestamp, firstPaid, feeSen,
        ...(invoiceId && { invoiceId }),
        ...(command.action === "SIGN" && { letterTemplate: unicodeLetterTemplate }),
        ...(financialStanding && { financialStanding }),
        command,
      };
      await assertCompletionAppendBudget(tx,id,metadata);
      await tx.audit.append({
        target:id, action:eventName, actorId:actor.userId,
        activeRole:actor.userId === provider ? null : actor.role,
        metadata,
      });
      if (trainingRemindersEnabled())
        await enqueueCompletionReminders(tx, id, command.action, result.state, timestamp);
    }
    return result.state;
  }

  function scopedView(state: State, record: Case, role: CompletionRole) {
    const scopes = record.scopes.map((item) => ({
      ...item,
      unitLabel: record.unitLabel.get(item.unitId),
      floorLabel: record.floorLabel.get(item.floorId),
    }));
    const stats = {
      version: state.version,
      closed: state.closed,
      scopes,
      letters: state.letters.map(({ number }) => number),
      invoice: state.invoice,
    };
    if (role === "PEMOHON" || role === "WAKIL_SYARIKAT") {
      return {
        ...stats,
        decisions: [
          ...new Map(
            state.letters.flatMap(({ decisions }) =>
              decisions.map(
                (item) => [item.unitId + "/" + item.floorId, item] as const,
              ),
            ),
          ).values(),
        ],
        responseSubmitted: Boolean(state.response),
      };
    }
    if (role === "PERANCANG_BANDAR" || role === "KEJURUTERAAN") {
      return {
        version: state.version,
        closed: state.closed,
        scopes,
        bktEnabled,
        technicalHistory: state.technicalHistory.filter((item)=>item.department===role),
        referral: state.referral && {
          deadline: state.referral.deadline,
          assigned: state.referral.departments.includes(role),
          comment: state.referral.comments[role] ?? null,
          acknowledged: state.referral.acknowledged.includes(role),
          acknowledgementRequired: Boolean(state.bkt),
        },
      };
    }
    const now = Date.now();
    return {
      ...stats,
      consolidation: technicalConsolidation(state, now),
      decisions: state.decisions,
      decisionSigned: state.decisionSigned,
      response: state.response,
      papers: state.papers,
      returnedPapers: state.returnedPapers,
      bktEnabled, bkt:state.bkt, technicalHistory:state.technicalHistory,
      recordsEnabled: recordsEnabled && (role === "PPSK" || role === "REKOD" || (reopenEnabled && (role === "PIC_KAWASAN" || role === exceptionRole))),
      referral: state.referral,
      overdue: overdueTechnicalDepartments(state, now).length > 0,
      decisionScope: state.decisionScope,
      decisionReturn: state.decisionReturn,
      endorsement: state.endorsement,
      decisionAmendments: state.decisionAmendments,
      expiredScopes: expiredDecisionScopes(state, now),
    };
  }

  const pageSize = 50;
  // Upper bound on cases replayed for one summary; beyond it the summary is
  // flagged incomplete rather than silently understated.
  const summaryCap = 2000;
  api.get("/completion/queue", async (req, reply) => {
    const { format, view } = z.strictObject({
      format: z.enum(["json", "csv"]).default("json"),
      view: z.enum(["all", "open", "overdue", "closed"]).default("all"),
    }).parse(req.query);
    const initial = await session(req, true, syntheticAuth());
    const manager = ["PIC_KAWASAN", "PPSK"].includes(initial.activeRole ?? "")
      ? await syntheticReviewOfficer(req)
      : null;
    if (manager && manager.district !== district)
      fail(404, "Tiada pelantikan latihan dalam skop ini.");
    const { officer, role } = manager
      ? { officer: manager.operator, role: manager.role }
      : await assigned(req);
    if (format === "csv" && !manager) fail(403, "Eksport latihan memerlukan PIC atau PPSK.");
    const result = await syntheticTransaction(
      async (raw) => {
        const tx = asCore(raw);
        await tx.lockPortalSession(officer, role, district);
        const rows = await completionData(tx).submissions.queue({
          district,
          manager,
          excludedActorId: officer.userId,
          includeSettledFirstPayment: bktEnabled && role === "URUS_SETIA_JK",
          limit: summaryCap + 1,
        });
        // F-07: totals cover every eligible case, not only the listed page.
        const cases = [];
        const summary = {
          sampled: 0,
          overdue: 0,
          closed: 0,
          paymentPending: 0,
          listed: 0,
          complete: rows.length <= summaryCap,
        };
        const now = Date.now();
        for (const { id } of rows.slice(0, summaryCap)) {
          try {
            const record = await lockedRow(tx, id, district, false);
            const state = await stateFor(tx, id, record.scopes);
            if (
              (role === "PERANCANG_BANDAR" || role === "KEJURUTERAAN") &&
              !state.referral?.departments.includes(role)
            )
              continue;
            const responsible =
              role === "PERANCANG_BANDAR" || role === "KEJURUTERAAN"
                ? [role]
                : (state.referral?.departments ?? []);
            const overdue = overdueTechnicalDepartments(state, now).some(
              (department) => responsible.includes(department),
            );
            if ((view === "open" && state.closed) ||
                (view === "closed" && !state.closed) ||
                (view === "overdue" && !overdue)) continue;
            summary.sampled++;
            if (state.closed) summary.closed++;
            if (overdue) summary.overdue++;
            if (manager && state.invoice && !state.invoice.settled)
              summary.paymentPending++;
            if (!manager && cases.length < pageSize)
              cases.push({ id, ...scopedView(state, record, role) });
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !("statusCode" in error) ||
              ![404, 409].includes(Number(error.statusCode))
            )
              throw error;
          }
        }
        summary.listed = cases.length;
        return { cases, summary };
      },
      { isolationLevel: "RepeatableRead" },
    );
    if (format === "json") return result;
    const { sampled, overdue, closed, paymentPending } = result.summary;
    return reply
      .header("Content-Disposition", `attachment; filename="staylink-latihan-${district}-${view}.csv"`)
      .header("X-Content-Type-Options", "nosniff")
      .type("text/csv; charset=utf-8")
      .send("daerah,penapis,kes,lewat,tutup,bayaran_tertunda,lengkap\r\n" +
        [district, view, sampled, overdue, closed, paymentPending, result.summary.complete ? "ya" : "tidak"].join(",") + "\r\n");
  });

  api.get("/completion/:id", async (req) => {
    const { id } = idParam.parse(req.params);
    const officer = await syntheticReviewOfficer(req);
    if (officer.district !== district)
      fail(404, "Tiada pelantikan latihan dalam skop ini.");
    return syntheticTransaction(
      async (raw) => {
        const tx = asCore(raw);
        const { snapshot } = await lockSyntheticReview(tx, id, officer, {
          forWrite: false,
        });
        const record = inventory(snapshot);
        return scopedView(
          await stateFor(tx, id, record.scopes),
          record,
          officer.role,
        );
      },
      { isolationLevel: "RepeatableRead" },
    );
  });

  api.get("/completion/:id/financial-ledger", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const { format } = z.strictObject({ format:z.enum(["json","csv"]).default("json") }).parse(req.query);
    const officer = await syntheticReviewOfficer(req);
    if (officer.role !== "PPSK" || officer.district !== district)
      fail(404, "Lejar latihan tidak tersedia.");
    const entries = await syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
      await lockSyntheticReview(tx, id, officer, { forWrite:false });
      return completionData(tx).ledger.entries(id);
    }, {isolationLevel:"RepeatableRead"});
    if (format === "json") return {entries};
    return reply.header("Content-Disposition", 'attachment; filename="staylink-lejar-latihan.csv"')
      .type("text/csv; charset=utf-8")
      .send(["peringkat,acara,nilai_sen,waktu_utc",
        ...entries.map(({stage,event,amountSen,createdAt})=>[stage,event,amountSen,createdAt.toISOString()].join(",")),
        ""].join("\r\n"));
  });

  async function reconcileLedger(req: FastifyRequest, apply: boolean) {
    const officer = await syntheticReviewOfficer(req);
    if (
      officer.role !== "PPSK" ||
      officer.district !== district ||
      (apply && process.env.STAYLINK_SYNTHETIC_LEDGER_BACKFILL !== "true")
    ) fail(404, "Padanan lejar latihan tidak tersedia.");
    const { id } = idParam.parse(req.params);
    return syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
      const { state, snapshot } = await lockSyntheticReview(tx, id, officer, { forWrite: apply });
      const report = await reconcileSyntheticLedger(tx, id, state.caseId, snapshot.units.map(({ id }) => id), inventory(snapshot).scopes, apply,
      );
      // K11: idempotent invoice-version backfill and reconciliation.
      const versions = await reconcileInvoiceVersions(tx, id, apply);
      if (versions.added > 0 || versions.voided > 0)
        await tx.audit.append({
          actorId: officer.operator.userId,
          activeRole: officer.role,
          target: id,
          action: "SYNTHETIC_INVOICE_VERSIONS_BACKFILLED",
          metadata: { missing: versions.missing, voidsMissing: versions.voidsMissing },
        });
      if (report.added > 0) {
        await tx.audit.append({
          actorId: officer.operator.userId,
          activeRole: officer.role,
          target: id,
          action: "SYNTHETIC_LEDGER_BACKFILLED",
          metadata: { slots: report.missing },
        });
      }
      if (apply) await tx.lockPortalSession(officer.operator,officer.role,officer.district);
      return { ...report, versions };
    }, apply ? undefined : { isolationLevel: "RepeatableRead" });
  }
  api.get("/completion/:id/financial-ledger/reconciliation", async (req) =>
    reconcileLedger(req, false),
  );
  api.post("/completion/:id/financial-ledger/reconciliation", { bodyLimit: 512 }, async (req) => {
    z.strictObject({ confirm: z.literal(true) }).parse(req.body);
    return reconcileLedger(req, true);
  });

  // K12 (Option A): Records owns the register (holds and ordinary reopen
  // decisions); PPSK requests. K13: exceptional requests are decided by the
  // configured higher-level role. PIC keeps read-only access to its district.
  const exceptionRole = exceptionalReopenRole();
  async function recordsOfficer(req:FastifyRequest, observe?: (actor: AuthSession) => void) {
    if (!recordsEnabled) fail(404, "Daftar rekod latihan tidak tersedia.");
    const initial = await session(req, true, syntheticAuth());
    observe?.(initial);
    if (initial.activeRole === "REKOD") {
      const { officer, role } = await assigned(req);
      if (role !== "REKOD") fail(404, "Daftar rekod latihan tidak tersedia.");
      return { operator: officer, role: role as CompletionRole, district, manager: null };
    }
    if (reopenEnabled && initial.activeRole === exceptionRole) {
      // K22: the configured higher-level officer must hold the synthetic
      // appointment for this district with a verified MFA session; database-
      // time authority is re-checked when the register is locked.
      const officer = await authorize(req, "profile", syntheticAuth());
      const appointed = (assignments as Record<string, string | undefined>)[exceptionRole];
      if (officer.activeRole !== exceptionRole || officer.user.kind !== "OFFICER" || !officer.mfaVerified ||
          !appointed || officer.userId !== appointed ||
          !officer.assignments.some((item) => item.roleId === exceptionRole && item.districtId === district))
        fail(404, "Daftar rekod latihan tidak tersedia.");
      return { operator: officer, role: exceptionRole as CompletionRole, district, manager: null };
    }
    const manager = await syntheticReviewOfficer(req);
    if ((manager.role !== "PPSK" && !(manager.role === "PIC_KAWASAN" && reopenEnabled)) || manager.district !== district)
      fail(404, "Daftar rekod latihan tidak tersedia.");
    return { operator: manager.operator, role: manager.role, district: manager.district, manager };
  }
  type RecordsOfficer = Awaited<ReturnType<typeof recordsOfficer>>;
  async function archivedCase(tx: Tx, id: string, officer: RecordsOfficer, forWrite: boolean) {
    if (!officer.manager) {
      // Database-time authority before reading; the case must be in the district.
      await tx.lockPortalSession(officer.operator, officer.role, district);
      const record = await lockedRow(tx, id, district, forWrite);
      const state = await stateFor(tx, id, record.scopes);
      if (!state.closed)
        fail(409, "Daftar rekod hanya tersedia selepas penutupan latihan.");
      return { ...record, state, draftId: record.row.draftId };
    }
    const { snapshot, state: review } = await lockSyntheticReview(tx, id, officer.manager, { forWrite });
    const caseInventory = inventory(snapshot);
    const state = await stateFor(tx, id, caseInventory.scopes);
    if (!state.closed)
      fail(409, "Daftar rekod hanya tersedia selepas penutupan latihan.");
    return { ...caseInventory, state, draftId: review.caseId };
  }
  async function closedRecord(tx:Tx, id:string, officer:RecordsOfficer, forWrite:boolean) {
    await archivedCase(tx, id, officer, forWrite);
    return syntheticRecordOverlay(tx,id);
  }
  function recordActions(overlay: Awaited<ReturnType<typeof closedRecord>>, officer: RecordsOfficer) {
    const independent = overlay.requestedBy !== null && overlay.requestedBy !== officer.operator.userId &&
      overlay.reopenStatus === "PENDING";
    if (officer.role === "PPSK") return overlay.reopenRequested ? [] :
      overlay.reopenRequestsExhausted ? (reopenEnabled ? ["REQUEST_EXCEPTIONAL_REOPEN"] : []) : ["REQUEST_REOPEN"];
    if (officer.role === "REKOD") return [
      overlay.legalHold ? "RELEASE_HOLD" : "PLACE_HOLD",
      ...(reopenEnabled && independent && overlay.reopenKind === "ORDINARY"
        ? [...(overlay.legalHold ? [] : ["APPROVE_REOPEN"]), "REJECT_REOPEN"] : []),
      ...(reopenEnabled && independent && overlay.reopenKind === "EXCEPTIONAL" && !overlay.reviewedBy
        ? ["REVIEW_EXCEPTIONAL_REOPEN"] : []),
    ];
    // K22: decided only after the Records review, by an officer who is
    // neither the requester nor the reviewer.
    if (officer.role === exceptionRole && independent && overlay.reopenKind === "EXCEPTIONAL" &&
        overlay.reviewedBy !== null && overlay.reviewedBy !== officer.operator.userId)
      return [...(overlay.legalHold ? [] : ["APPROVE_EXCEPTIONAL_REOPEN"]), "REJECT_EXCEPTIONAL_REOPEN"];
    return [];
  }
  function recordView(overlay: Awaited<ReturnType<typeof closedRecord>>, officer: RecordsOfficer) {
    const { requestedBy: _requestedBy, reviewedBy, ...view } = overlay;
    return { ...view, exceptionalReviewed: reviewedBy !== null, reopenEnabled, exceptionApproverRole: exceptionRole,
      allowedActions: recordActions(overlay, officer) };
  }
  // K21/K22: the cases awaiting the synthetic authority officers (Director:
  // reviewed exceptional reopen requests; authorised financial officer:
  // reviewed waivers) in this district. Read-only; decisions use the
  // existing records and waiver routes.
  api.get("/completion/authority/queue", async (req) => {
    const active = (await session(req, true, syntheticAuth())).activeRole;
    const financeApprover = waiverApproverRole();
    const reopenOfficer = reopenEnabled && active === exceptionRole ? await recordsOfficer(req) : null;
    const financeOfficer = active === financeApprover &&
      process.env.STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS === "true"
      ? await syntheticFinanceOfficer(req, financeApprover) : null;
    if (!reopenOfficer && !financeOfficer) fail(404, "Tiada tugasan pegawai berkuasa latihan.");
    const operator = (reopenOfficer?.operator ?? financeOfficer!.operator);
    return syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
      await tx.lockPortalSession(operator, active as CompletionRole, district);
      const items: { id: string; kind: "EXCEPTIONAL_REOPEN" | "WAIVER" }[] = [];
      if (reopenOfficer) {
        const targets = await completionData(tx).records.recentTargets(
          { action: "SYNTHETIC_ARCHIVE_CONTROL", key: "action", value: "REVIEW_EXCEPTIONAL_REOPEN" }, 100);
        for (const target of targets) {
          if ((await caseDistrict(tx, target)) !== district) continue;
          const overlay = await syntheticRecordOverlay(tx, target);
          if (overlay.reopenStatus === "PENDING" && overlay.reopenKind === "EXCEPTIONAL" && overlay.reviewedBy &&
              overlay.reviewedBy !== operator.userId && overlay.requestedBy !== operator.userId)
            items.push({ id: target, kind: "EXCEPTIONAL_REOPEN" });
        }
      }
      if (financeOfficer) {
        const targets = await completionData(tx).records.recentTargets(
          { action: "SYNTHETIC_FINANCIAL_WAIVER", key: "event", value: "REVIEWED" }, 100);
        for (const target of targets) {
          if ((await caseDistrict(tx, target)) !== district) continue;
          if (await syntheticWaiversAwaitingDecision(tx, target)) items.push({ id: target, kind: "WAIVER" });
        }
      }
      return { district, role: active, items };
    }, { isolationLevel: "RepeatableRead" });
  });
  api.get("/completion/:id/records", async (req) => {
    const officer = await recordsOfficer(req);
    const {id} = idParam.parse(req.params);
    return syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
      const overlay = await closedRecord(tx,id,officer,false);
      await tx.audit.append({
        actorId:officer.operator.userId,activeRole:officer.role,
        action:"SYNTHETIC_ARCHIVE_ACCESSED",target:id,
      });
      return recordView(overlay, officer);
    },{isolationLevel:"RepeatableRead"});
  });
  api.post("/completion/:id/records", {bodyLimit:4096}, (req) =>
    withAuthorityDenialAudit(req, "K22", district, async (observe) => {
      const officer = await recordsOfficer(req, observe);
      const {id} = idParam.parse(req.params);
      const input = z.union([recordAction, reopenDecision, exceptionalReopenRequest, exceptionalReopenReview, exceptionalReopenDecision]).parse(req.body);
      const approving = input.action === "APPROVE_REOPEN" || input.action === "APPROVE_EXCEPTIONAL_REOPEN";
      return syntheticTransaction(async (raw) => {
        const tx = asCore(raw);
        const current = await closedRecord(tx,id,officer,true);
        if (input.version !== current.version || current.version >= 100)
          fail(409, "Versi daftar rekod latihan tidak tersedia.");
        // Role and independence are checked against the locked register, so a
        // concurrent change cannot widen what this officer may do.
        if (!recordActions(current, officer).includes(input.action)) {
          const owner = {PLACE_HOLD:"REKOD",RELEASE_HOLD:"REKOD",APPROVE_REOPEN:"REKOD",REJECT_REOPEN:"REKOD",
            REQUEST_REOPEN:"PPSK",REQUEST_EXCEPTIONAL_REOPEN:"PPSK",REVIEW_EXCEPTIONAL_REOPEN:"REKOD",
            APPROVE_EXCEPTIONAL_REOPEN:exceptionRole,REJECT_EXCEPTIONAL_REOPEN:exceptionRole}[input.action];
          if (owner !== officer.role)
            denyAuthority(403, "Peranan rekod latihan tidak membenarkan tindakan ini.", "ROLE_FORBIDDEN");
          if ((input.action.includes("APPROVE") || input.action.includes("REJECT") || input.action.includes("REVIEW")) &&
              current.reopenStatus === "PENDING" &&
              (current.requestedBy === officer.operator.userId || current.reviewedBy === officer.operator.userId))
            denyAuthority(403, "Keputusan buka semula memerlukan pegawai bebas.", "SAME_ACTOR");
          const awaitingReview = current.reopenKind === "EXCEPTIONAL" && current.reopenStatus === "PENDING" &&
            current.reviewedBy === null && (input.action === "APPROVE_EXCEPTIONAL_REOPEN" || input.action === "REJECT_EXCEPTIONAL_REOPEN");
          denyAuthority(409, "Tindakan rekod telah direkodkan atau tidak sah.", awaitingReview ? "REVIEW_REQUIRED" : "STATE_CONFLICT");
        }
        const successor = approving ? await createReopenedDraft(tx, id) : null;
        if (successor) await tx.audit.append({
          actorId: officer.operator.userId, activeRole: officer.role, target: successor.id,
          action: "SYNTHETIC_REOPEN_SUCCESSOR_CREATED", metadata: { originalSubmissionId: id },
        });
        await tx.audit.append({
          actorId:officer.operator.userId,activeRole:officer.role,target:id,
          action:"SYNTHETIC_ARCHIVE_CONTROL",metadata:{...input,version:current.version+1,
            ...(successor && {successorDraftId:successor.id}),
          },
        });
        const overlay = await syntheticRecordOverlay(tx,id);
        await tx.lockPortalSession(officer.operator,officer.role,officer.district);
        return recordView(overlay, officer);
      });
    }),
  );

  api.post("/completion/:id", { bodyLimit: 390_000 }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = edit.parse(req.body);
    const managing = !["COMMENT", "DECIDE", "SIGN", "RETURN_PAPER", "RECEIVE_BKT", "ACK_REFERRAL",
      "RETURN_DECISION", "AMEND_DECISION", "ENDORSE_DECISION", "SETTLE_SECOND", "CLOSE"].includes(
      input.command.action,
    );
    const manager = managing ? await syntheticReviewOfficer(req) : null;
    if (!bktEnabled && ["RECEIVE_BKT","ACK_REFERRAL","RETURN_COMMENT"].includes(input.command.action))
      fail(404, "Aliran BKT latihan tidak diaktifkan.");
    if (manager && manager.district !== district)
      fail(404, "Tiada pelantikan latihan dalam skop ini.");
    return syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
      const { record, operator, actor } = manager
        ? await (async () => {
            const { snapshot, state } = await lockSyntheticReview(tx,
              id,
              manager,
            );
            if (state.status !== "REGISTERED")
              fail(409, "Daftar serahan latihan dahulu.");
            return {
              record: inventory(snapshot),
              operator: manager.operator,
              actor: { userId: manager.operator.userId, role: manager.role },
            };
          })()
        : await assignedCase(tx, req, id);
      const state = await stateFor(tx, id, record.scopes);
      if (bktEnabled && input.command.action === "REFER" && !state.bkt)
        fail(409, "Rekod penerimaan BKT latihan dahulu.");
      if (state.version !== input.version)
        fail(409, "Versi aliran latihan sudah berubah.");
      const next = await mutate(
        tx,
        id,
        state,
        record.scopes,
        actor,
        input.command,
      );
      const command = input.command;
      if (command.action === "REFER" || command.action === "REREFER") {
        const referred = next.referral?.departments ?? [];
        if (next.referral && trainingRemindersEnabled()) {
          await enqueueTechnicalReminders(tx,id,district,next.referral,assignments,process.env.STAYLINK_SYNTHETIC_SUPERVISOR_ID);
        }

        await completionData(tx).notifications.create(
          referred.map((department) => ({
            userId: assignments[department],
            type: "SYNTHETIC_REVIEW",
            title: "Rujukan teknikal LATIHAN STAYLink",
            message:
              "Tugasan latihan baharu tersedia dalam dashboard. Tempoh ulasan tujuh hari kalendar.",
          })),
        );
      }
      if (
        input.command.action === "SIGN" ||
        input.command.action === "CLOSE" ||
        (input.command.action === "COMMENT" && state.referral?.paperSubmitted)
      ) {
        const applicantId = await completionData(tx).submissions.actorOf(id);
        const late = input.command.action === "COMMENT";
        await completionData(tx).notifications.create([{
          userId: late ? assignments.URUS_SETIA_JK : applicantId,
          type: "SYNTHETIC_REVIEW",
          title: "Makluman LATIHAN STAYLink",
          message: late
            ? "Ulasan teknikal susulan telah diterima selepas KP diserah."
            : input.command.action === "SIGN"
              ? "Surat keputusan latihan tersedia dalam portal."
              : "Permohonan latihan ditutup.",
        }]);
      }
      // K03/K04 hand-offs: tell the next responsible officer, never the applicant,
      // until a corrected decision is signed.
      const handoff: Partial<Record<string, { to: string | undefined; message: string }>> = {
        RETURN_DECISION: {
          to: assignments.URUS_SETIA_JK,
          message: "Keputusan latihan dikembalikan oleh Pegawai Penandatangan untuk pembetulan.",
        },
        AMEND_DECISION: {
          to: assignments.PEGAWAI_PENANDATANGAN,
          message: next.endorsement?.required && !next.endorsement.minute
            ? "Keputusan latihan dipinda secara substantif dan menunggu pengesahan semula Jawatankuasa."
            : "Keputusan latihan telah dipinda dan sedia untuk tandatangan.",
        },
        ENDORSE_DECISION: {
          to: assignments.PEGAWAI_PENANDATANGAN,
          message: "Pindaan keputusan latihan telah disahkan semula oleh Jawatankuasa.",
        },
        REFER_EXPIRED: {
          to: process.env.STAYLINK_SYNTHETIC_SUPERVISOR_ID,
          message: "SKB atau Tangguh latihan tamat tempoh dirujuk untuk tindakan penyelia.",
        },
      };
      const notice = handoff[input.command.action];
      if (notice?.to)
        await completionData(tx).notifications.create([
          { userId: notice.to, type: "SYNTHETIC_REVIEW", title: "Makluman LATIHAN STAYLink", message: notice.message },
        ]);
      if (input.command.action === "SUBMIT_PAPER" && state.bkt)
        await bindBktPaperAttachments(tx,id,next.version);
      await tx.lockPortalSession(operator, actor.role, district);
      return scopedView(next, record, actor.role);
    });
  });

  async function applicantRecord(tx: Tx, draftId: string, actorId: string) {
    await syntheticAuthorizedDraft(tx, actorId, draftId);
    const latest = await completionData(tx).submissions.activeForDraft(draftId);
    if (!latest) fail(404, "Tiada rujukan latihan.");
    return lockedRow(tx, latest.id);
  }

  api.get("/drafts/:id/completion", async (req) => {
    const { id } = idParam.parse(req.params);
    const operator = await applicant(req, syntheticAuth());
    return syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
      const record = await applicantRecord(tx, id, operator.userId);
      const state = await stateFor(tx, record.row.id, record.scopes);
      const successor = reopenEnabled && state.closed
        ? (await syntheticRecordOverlay(tx, record.row.id)).successorDraftId : null;
      if (successor) {
        if (await getReopenSuccessor(tx, record.row.id) !== successor)
          fail(409, "Pautan draf susulan latihan tidak konsisten.");
        await syntheticAuthorizedDraft(tx, operator.userId, successor);
      }
      return { ...scopedView(state, record, "PEMOHON"), ...(successor && { successorDraftId: successor }) };
    });
  });
  api.post("/drafts/:id/completion", { bodyLimit: 4096 }, async (req) => {
    const { id } = idParam.parse(req.params);
    const input = edit.parse(req.body);
    if (input.command.action !== "RESPOND")
      fail(403, "Tindakan pemohon tidak sah.");
    const operator = await applicant(req, syntheticAuth());
    return syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
      const role = await lockSyntheticApplicantSession(tx, operator);
      const record = await applicantRecord(tx, id, operator.userId);
      const state = await stateFor(tx, record.row.id, record.scopes);
      if (state.version !== input.version)
        fail(409, "Versi aliran latihan sudah berubah.");
      return scopedView(
        await mutate(
          tx,
          record.row.id,
          state,
          record.scopes,
          {
            role,
            userId: operator.userId,
          },
          input.command,
        ),
        record,
        role,
      );
    });
  });
  async function downloadCaseLetter(req: FastifyRequest, reply: FastifyReply, archive: boolean) {
    const { id, number } = letterParam.parse(req.params);
    const officer = archive ? await recordsOfficer(req) : null;
    const operator = officer?.operator ?? await applicant(req, syntheticAuth());
    const { format } = z.strictObject({ format: z.enum(["txt", "pdf"]).default("txt") }).parse(req.query);
    const { contents, signedAt, templateVersion } = await syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
      const record = officer ? await archivedCase(tx, id, officer, false) : await (async () => {
        const original = await applicantRecord(tx, id, operator.userId);
        return { ...original, draftId: original.row.draftId, state: await stateFor(tx, original.row.id, original.scopes) };
      })();
      const letter = record.state.letters.find((item) => item.number === number);
      if (!letter) fail(404, "Surat latihan tidak ditemui.");
      if (officer) await tx.audit.append({
        actorId: operator.userId, activeRole: officer.role, action: "SYNTHETIC_ARCHIVE_LETTER_ACCESSED",
        target: id, metadata: { number, format },
      });
      const clean = (value: string | undefined) =>
        (value ?? "").replace(/[\r\n\t]/g, " ");
      return { signedAt: letter.signedAt, templateVersion: letter.templateVersion, contents: [
          "STAYLink MBSP — LATIHAN / TIADA KESAN RASMI",
          "Rujukan latihan: SYNTHETIC-" + record.draftId,
          number === 1
            ? "Surat keputusan induk"
            : "Surat susulan kepada surat induk versi 1",
          "Versi " + number + " · " + new Date(letter.signedAt).toISOString(),
          "Tandatangan disimulasikan.",
          "Unit | Tingkat | Keputusan | Sebab | Tarikh syarat | Tarikh susulan",
          ...letter.decisions.map((d) =>
            [
              record.unitLabel.get(d.unitId),
              record.floorLabel.get(d.floorId),
              d.outcome,
              d.reason,
              d.conditionUntil,
              d.followUpBy,
            ]
              .map(clean)
              .join(" | "),
          ),
          "Kapasiti pekerja: Mengikut jumlah kapasiti yang ditetapkan oleh JTK.",
        ].join("\n") + "\n" };
    });
    if (format === "pdf") {
      let bytes: Buffer;
      try {
        bytes = templateVersion === unicodeLetterTemplate
          ? await unicodeTrainingPdf(contents, signedAt, templateVersion)
          : await trainingLetterPdf(contents, signedAt);
      } catch (error) {
        if (error instanceof UnsupportedTrainingGlyph)
          fail(422, "Sebahagian aksara belum disokong oleh PDF latihan. Muat turun versi teks UTF-8.");
        throw error;
      }
      return reply
        .header("Content-Digest", trainingPdfDigest(bytes))
        .header("Content-Disposition", `attachment; filename="staylink-latihan-v${number}.pdf"`)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox")
        .header("X-Staylink-Letter-Template", templateVersion)
        .type("application/pdf")
        .send(bytes);
    }
    return reply
      .header(
        "Content-Disposition",
        `attachment; filename="staylink-latihan-v${number}.txt"`,
      )
      .type("text/plain; charset=utf-8")
      .send(contents);
  }
  api.get("/drafts/:id/completion/letters/:number", (req, reply) => downloadCaseLetter(req, reply, false));
  if (reopenEnabled) api.get("/completion/:id/records/letters/:number", (req, reply) => downloadCaseLetter(req, reply, true));
  api.post(
    "/callbacks/payment-second/:id",
    { bodyLimit: 8192 },
    async (req) => {
      const { id } = idParam.parse(req.params);
      const { payload } = z
        .strictObject({ payload: z.string().max(4096) })
        .parse(req.body);
      const signature = req.headers["x-staylink-synthetic-signature"];
      if (typeof signature !== "string")
        fail(401, "Callback latihan tidak sah.");
      const verified = verifyMockCallback(payload, signature, secret);
      if (verified.status !== "VERIFIED")
        fail(401, "Callback latihan tidak sah.");
      return syntheticTransaction(async (raw) => {
      const tx = asCore(raw);
        const record = await lockedRow(tx, id);
        const state = await stateFor(tx, id, record.scopes);
        const event = verified.event;
        if (
          !state.invoice ||
          event.invoiceId !== state.invoice.id ||
          event.eventId !== state.invoice.id ||
          event.providerReference !== `SYNTHETIC-${state.invoice.id}` ||
          event.amountSen !== state.invoice.amountSen
        )
          fail(409, "Padanan invois kedua tidak sah.");
        if (state.invoice.settled) return { result: "REPLAY" };
        await mutate(
          tx,
          id,
          state,
          record.scopes,
          {
            userId: provider,
            role: "PPSK",
          },
          { action: "SETTLE_SECOND" },
        );
        return { result: "SETTLED" };
      });
    },
  );
}
