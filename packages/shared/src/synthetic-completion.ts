import type { z } from "zod";
import {
  canActOnCompletion,
  completionProvider,
  trainingLetterTemplate,
  type TrainingLetterVersion,
  departments,
  type TechnicalDepartment,
  type CompletionRole,
  type CompletionCommand,
  type determination,
} from "./synthetic-completion-contract.js";
export {
  canActOnCompletion,
  completionCommand,
  completionRoles,
} from "./synthetic-completion-contract.js";
export type {
  CompletionRole,
  CompletionCommand,
} from "./synthetic-completion-contract.js";

export const completionDatabaseName =
  /^staylink_issue62_personal_completion[a-z0-9]{0,14}_test$/;

export const completionHistoryLimit = 5_000;
export const completionHistorySegmentSize = 250;
export const completionHistoryByteLimit = 8 * 1024 * 1024;

export function assertCompletionHistoryCount(count: number) {
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > completionHistoryLimit
  )
    throw Error("Sejarah latihan melebihi had persediaan.");
}

type Determination = z.infer<typeof determination>;
type Scope = Pick<Determination, "unitId" | "floorId">;
type Comment = Extract<CompletionCommand, { action: "COMMENT" }>;
const day = 86_400_000;
const mytOffset = 8 * 3_600_000;
export const technicalReferralSlaDays = 7;

// K07 (owner decision 15 Dec 2026): the technical referral SLA is seven calendar
// days. Day 0 is the Malaysia (UTC+8, no DST) calendar date on which REFER or
// REREFER is recorded; day 1 is the following calendar date. The SLA ends at
// 23:59:59.999 Malaysia time on day seven, so a referral at any time on
// Monday 1 June is due by the end of Monday 8 June.
export function startOfMalaysiaDay(timestamp: number) {
  return Math.floor((timestamp + mytOffset) / day) * day - mytOffset;
}
export function technicalReferralDeadline(referredAt: number) {
  return startOfMalaysiaDay(referredAt) + (technicalReferralSlaDays + 1) * day - 1;
}
// Referrals recorded strictly before this instant are past their deadline at `now`.
export function technicalReferralOverdueBefore(now: number) {
  return startOfMalaysiaDay(now) - technicalReferralSlaDays * day;
}
export function malaysiaDate(timestamp: number) {
  return new Date(timestamp + mytOffset).toISOString().slice(0, 10);
}
export const noTechnicalComment =
  "Tiada ulasan diterima daripada jabatan berkenaan dalam tempoh tujuh (7) hari kalendar yang ditetapkan. Sehubungan itu, jabatan berkenaan hendaklah mengemukakan ulasan semasa mesyuarat pertimbangan.";
export function returnedTechnicalComment(reason: string) {
  return `Ulasan jabatan telah dikembalikan untuk pembetulan dan ulasan pindaan belum diterima sebelum Kertas Pertimbangan diserahkan. Sebab pemulangan: ${reason}. Jabatan berkenaan hendaklah mengemukakan ulasan pindaan semasa mesyuarat pertimbangan.`;
}
export type TechnicalCommentStatus = "RECEIVED" | "RETURNED" | "NOT_RECEIVED";
const key = (item: Scope) => item.unitId + "/" + item.floorId;

export function sixMonthLimit(timestamp: number) {
  const myt = new Date(timestamp + mytOffset);
  const month = myt.getUTCMonth() + 6;
  const lastDate = new Date(
    Date.UTC(myt.getUTCFullYear(), month + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(myt.getUTCFullYear(), month, Math.min(lastDate, myt.getUTCDate())),
  )
    .toISOString()
    .slice(0, 10);
}

type Paper = {
  submittedVersion: number;
  summary: string;
  comments: {
    department: TechnicalDepartment;
    text: string;
    details: Comment["details"];
    status?: TechnicalCommentStatus;
  }[];
};
type StoredDecision = Determination & { firstConditionAt?: number };

export function completionState() {
  return {
    version: 0,
    bkt: null as null | { receivedAt: number; note: string },
    technicalHistory: [] as {
      department: TechnicalDepartment;
      version: number;
      action: "SUBMITTED" | "RETURNED";
      comment: Omit<Comment, "action"> | null;
      reason: string | null;
    }[],
    referral: null as null | {
      deadline: number;
      version: number;
      paperSubmitted: boolean;
      departments: TechnicalDepartment[];
      acknowledged: TechnicalDepartment[];
      comments: Partial<Record<TechnicalDepartment, Omit<Comment, "action">>>;
      returned?: Partial<Record<TechnicalDepartment, string>>;
    },
    papers: [] as Paper[],
    returnedPapers: [] as { paper: Paper; reason: string; returnedVersion: number }[],
    decisions: [] as StoredDecision[],
    // The decisions in force before the current unsigned round, and when that
    // round was decided (the original approval date for an SKB in the round).
    priorDecisions: [] as StoredDecision[],
    decidedAt: null as number | null,
    decisionReturn: null as null | { reason: string; version: number },
    endorsement: null as null | {
      required: boolean;
      minute: string | null;
      version: number | null;
    },
    decisionAmendments: [] as {
      version: number;
      reason: string;
      substantive: boolean;
      returnReason: string | null;
    }[],
    letters: [] as {
      number: number;
      decisions: Determination[];
      signedAt: number;
      templateVersion: TrainingLetterVersion;
    }[],
    decisionSigned: false,
    decisionScope: [] as string[],
    response: null as null | {
      note: string;
      checkedBy: string | null;
      lateScopes: Scope[];
      allowed: boolean;
      referred: boolean;
      origin?: "APPLICANT" | "EXPIRY";
    },
    invoice: null as null | { id: string; amountSen: number; settled: boolean },
    closed: false,
  };
}
export type CompletionState = ReturnType<typeof completionState>;

type CompletionContext = {
  role: CompletionRole;
  actorId: string;
  now: number;
  scopes: Scope[];
  firstPaid: boolean;
  letterTemplate?: TrainingLetterVersion;
  feeSen: number | null;
  invoiceId?: string;
};

// K03: a signed SKB whose condition date, or a signed Tangguh whose committee
// period, has passed (Malaysia date) awaits an authorised officer's referral.
// The engine never closes or rejects such a scope automatically.
export function expiredDecisionScopes(state: CompletionState, now: number): Scope[] {
  if (!state.decisionSigned || state.closed) return [];
  const today = malaysiaDate(now);
  return state.decisions
    .filter(
      (item) =>
        (item.outcome === "SKB" && !!item.conditionUntil && item.conditionUntil < today) ||
        (item.outcome === "TANGGUH" && !!item.followUpBy && item.followUpBy < today),
    )
    .map(({ unitId, floorId }) => ({ unitId, floorId }));
}

const substantiveFields = ["outcome", "conditionUntil", "followUpBy"] as const;

// Validates one decision round against the scopes it must cover. `start`
// returns the SKB condition clock for a scope: the original approval of the
// first SKB for that scope, kept across renewals and corrections.
function determine(
  decisions: Determination[],
  required: Scope[],
  scopeKeys: Set<string>,
  firstConditionAt: (item: Scope) => number | undefined,
  approvedAt: number,
  now: number,
  enforceCurrentRules: boolean,
): StoredDecision[] {
  if (
    new Set(decisions.map(key)).size !== decisions.length ||
    !decisions.every((item) => scopeKeys.has(key(item))) ||
    decisions.length !== required.length ||
    required.some((item) => !decisions.some((d) => key(d) === key(item)))
  )
    throw Error("Keputusan mesti meliputi tepat semua skop yang menunggu keputusan.");
  const today = malaysiaDate(now);
  return decisions.map((item) => {
    const first = firstConditionAt(item);
    if (item.followUpBy && (item.outcome !== "TANGGUH" || item.followUpBy < today))
      throw Error("Tarikh susulan mesti untuk keputusan TANGGUH dan belum berlalu.");
    // K03: the committee sets the Tangguh period. Older journals may omit it.
    if (enforceCurrentRules && item.outcome === "TANGGUH" && !item.followUpBy)
      throw Error("Tempoh Tangguh mesti ditetapkan oleh Jawatankuasa.");
    if (item.outcome === "SKB") {
      const start = first ?? approvedAt;
      if (
        !item.conditionUntil ||
        item.conditionUntil < today ||
        item.conditionUntil > sixMonthLimit(start)
      )
        throw Error("Tempoh keseluruhan SKB tidak boleh melebihi enam bulan dari kelulusan asal.");
      return { ...item, firstConditionAt: start };
    }
    if (item.conditionUntil) throw Error("Tarikh syarat hanya terpakai kepada SKB.");
    return { ...item, ...(first !== undefined && { firstConditionAt: first }) };
  });
}

export function applyCompletion(
  state: CompletionState,
  command: CompletionCommand,
  context: CompletionContext,
) {
  return evolveCompletion(state, command, context, false);
}

// The journal owns its replay projection and discards it on failure.
export function replayCompletionCommand(
  projection: CompletionState,
  command: CompletionCommand,
  context: CompletionContext,
) {
  return evolveCompletion(projection, command, context, true);
}

function evolveCompletion(
  state: CompletionState,
  command: CompletionCommand,
  context: CompletionContext,
  replay: boolean,
): { state: CompletionState; changed: boolean } {
  const { role, actorId, now, scopes } = context;
  const { action } = command;
  if (
    !canActOnCompletion(
      role,
      action,
      replay || (actorId === completionProvider && action === "SETTLE_SECOND"),
    )
  )
    throw Error("Peranan tidak dibenarkan.");
  if (action === "SETTLE_SECOND" && state.invoice?.settled)
    return { state, changed: false };
  if (state.closed) throw Error("Permohonan telah ditutup.");
  assertCompletionHistoryCount(state.version + 1);
  const next = replay ? state : structuredClone(state);
  const { referral, response } = next;
  const pending = next.decisions.filter(
    ({ outcome }) => outcome === "TANGGUH" || outcome === "SKB",
  );
  const scopeKeys = new Set(scopes.map(key));
  const uniqueValid = (items: Scope[]) =>
    new Set(items.map(key)).size === items.length &&
    items.every((item) => scopeKeys.has(key(item)));
  switch (command.action) {
    case "RECEIVE_BKT":
      if (next.bkt || referral || !context.firstPaid)
        throw Error(
          "Penerimaan BKT latihan memerlukan bayaran pertama dan kes yang belum dirujuk.",
        );
      next.bkt = { receivedAt: now, note: command.note };
      break;
    case "ACK_REFERRAL": {
      const department = role as TechnicalDepartment;
      if (
        !next.bkt ||
        !referral?.departments.includes(department) ||
        referral.acknowledged.includes(department)
      )
        throw Error("Penerimaan rujukan tidak tersedia.");
      referral.acknowledged.push(department);
      break;
    }
    case "RETURN_COMMENT": {
      if (
        !next.bkt ||
        !referral ||
        referral.paperSubmitted ||
        !referral.comments[command.department]
      )
        throw Error(
          "Ulasan tiada atau telah dimasukkan dalam snapshot Kertas Pertimbangan.",
        );
      delete referral.comments[command.department];
      referral.returned = { ...referral.returned, [command.department]: command.reason };
      next.technicalHistory.push({
        department: command.department,
        version: state.version + 1,
        action: "RETURNED",
        comment: null,
        reason: command.reason,
      });
      break;
    }
    case "REFER":
      if (
        !context.firstPaid ||
        referral ||
        !scopes.length ||
        scopes.length > 300
      )
        throw Error("Bayaran pertama atau skop rujukan belum disahkan.");
      next.referral = {
        departments: [...departments],
        comments: {},
        acknowledged: [],
        deadline: technicalReferralDeadline(now),
        version: state.version + 1,
        paperSubmitted: false,
      };
      break;
    case "REREFER":
      if (
        !response?.allowed ||
        response.referred ||
        !next.decisionSigned ||
        !pending.length ||
        new Set(command.departments).size !== command.departments.length ||
        // F-08: a follow-up paper already submitted for this round must be
        // decided or returned before the case can be referred again.
        (replay
          ? next.papers.length < next.letters.length
          : next.papers.length !== next.letters.length)
      )
        throw Error(
          "Rujukan semula memerlukan semakan dan pengesahan susulan.",
        );
      response.referred = true;
      next.referral = {
        departments: command.departments,
        comments: {},
        acknowledged: [],
        deadline: technicalReferralDeadline(now),
        version: state.version + 1,
        paperSubmitted: false,
      };
      break;
    case "COMMENT": {
      const department = role as TechnicalDepartment;
      if (
        !referral?.departments.includes(department) ||
        referral.comments[department] ||
        (next.bkt && !referral.acknowledged.includes(department)) ||
        !uniqueValid(command.details)
      )
        throw Error("Ulasan atau skop rujukan tidak sah.");
      referral.comments[department] = {
        general: command.general,
        details: command.details,
      };
      if (referral.returned?.[department]) delete referral.returned[department];
      if (next.bkt) next.technicalHistory.push({
        department,version:state.version+1,action:"SUBMITTED",
        comment:referral.comments[department],reason:null,
      });
      break;
    }
    case "SUBMIT_PAPER":
      if (
        !referral ||
        next.papers.length !== next.letters.length ||
        (next.letters.length > 0 && !response?.allowed) ||
        // Journals recorded under the earlier 168-hour clock stay replayable.
        (!replay &&
          now <= referral.deadline &&
          referral.departments.some((d) => !referral.comments[d]))
      )
        throw Error("Kertas Pertimbangan belum sedia diserah.");
      referral.paperSubmitted = true;
      next.papers.push({
        submittedVersion: state.version + 1,
        summary: command.summary,
        comments: referral.departments.map((department) => {
          const received = referral.comments[department];
          const returnReason = referral.returned?.[department];
          // F-06: a comment returned for correction is not "no comment received".
          return {
            department,
            text: received?.general ??
              (returnReason ? returnedTechnicalComment(returnReason) : noTechnicalComment),
            details: received?.details ?? [],
            status: received ? "RECEIVED" : returnReason ? "RETURNED" : "NOT_RECEIVED",
          };
        }),
      });
      break;
    case "RETURN_PAPER": {
      if (
        !referral?.paperSubmitted ||
        next.papers.length !== next.letters.length + 1 ||
        (next.decisions.length > 0 && !next.decisionSigned)
      )
        throw Error("Kertas Pertimbangan tiada atau keputusan telah direkod.");
      const paper = next.papers.pop()!;
      next.returnedPapers.push({
        paper,
        reason: command.reason,
        returnedVersion: state.version + 1,
      });
      referral.paperSubmitted = false;
      break;
    }
    case "DECIDE": {
      const required = next.decisions.length ? pending : scopes;
      if (
        next.papers.length !== next.letters.length + 1 ||
        (next.decisions.length > 0 &&
          (!next.decisionSigned || !response?.allowed))
      )
        throw Error(
          "Keputusan mesti meliputi tepat semua skop yang menunggu keputusan.",
        );
      const previous = new Map(next.decisions.map((item) => [key(item), item]));
      const changed = determine(
        command.decisions,
        required,
        scopeKeys,
        (item) => previous.get(key(item))?.firstConditionAt,
        now,
        now,
        !replay,
      );
      const changedKeys = new Set(changed.map(key));
      next.priorDecisions = next.decisions;
      next.decisions = [
        ...next.decisions.filter((item) => !changedKeys.has(key(item))),
        ...changed,
      ];
      next.decisionScope = [...changedKeys];
      next.decidedAt = now;
      next.decisionReturn = null;
      next.endorsement = null;
      next.decisionSigned = false;
      next.response = null;
      break;
    }
    case "RETURN_DECISION":
      if (!next.decisions.length || next.decisionSigned || next.decisionReturn)
        throw Error("Tiada keputusan belum bertandatangan untuk dikembalikan.");
      next.decisionReturn = { reason: command.reason, version: state.version + 1 };
      break;
    case "AMEND_DECISION": {
      if (!next.decisions.length || next.decisionSigned || next.decidedAt === null)
        throw Error("Hanya keputusan belum bertandatangan boleh dipinda.");
      const current = new Map(next.decisions.map((item) => [key(item), item]));
      const prior = new Map(next.priorDecisions.map((item) => [key(item), item]));
      const required = next.decisionScope.map((value) => current.get(value)!);
      const decidedAt = next.decidedAt;
      const amended = determine(
        command.decisions,
        required,
        scopeKeys,
        (item) => prior.get(key(item))?.firstConditionAt,
        decidedAt,
        now,
        !replay,
      );
      // K04: a change of outcome, SKB condition date or Tangguh period is
      // substantive and needs the committee to re-endorse the corrected decision.
      const substantive = amended.some((item) => {
        const before = current.get(key(item))!;
        return substantiveFields.some((field) => before[field] !== item[field]);
      });
      if (!substantive && amended.every((item) => current.get(key(item))!.reason === item.reason))
        throw Error("Pindaan tidak mengubah keputusan.");
      next.decisions = [
        ...next.decisions.filter((item) => !next.decisionScope.includes(key(item))),
        ...amended,
      ];
      next.decisionAmendments.push({
        version: state.version + 1,
        reason: command.reason,
        substantive,
        returnReason: next.decisionReturn?.reason ?? null,
      });
      next.decisionReturn = null;
      // A wording-only correction keeps any endorsement already recorded.
      if (substantive) next.endorsement = { required: true, minute: null, version: null };
      break;
    }
    case "ENDORSE_DECISION":
      if (
        next.decisionSigned ||
        next.decisionReturn ||
        !next.endorsement?.required ||
        next.endorsement.minute
      )
        throw Error("Tiada pindaan substantif menunggu pengesahan Jawatankuasa.");
      next.endorsement = {
        required: true,
        minute: command.minute,
        version: state.version + 1,
      };
      break;
    case "REFER_EXPIRED": {
      const expired = expiredDecisionScopes(next, now);
      if (response || !expired.length)
        throw Error("Tiada SKB atau Tangguh tamat tempoh untuk dirujuk.");
      next.response = {
        note: command.note,
        lateScopes: expired,
        checkedBy: actorId,
        allowed: false,
        referred: false,
        origin: "EXPIRY",
      };
      break;
    }
    case "SIGN":
      if (
        !next.decisions.length ||
        next.decisionSigned ||
        next.papers.length !== next.letters.length + 1
      )
        throw Error("Tiada keputusan untuk dipertandatangani.");
      if (next.decisionReturn)
        throw Error("Keputusan telah dikembalikan kepada Urus Setia JK untuk pembetulan.");
      if (next.endorsement?.required && !next.endorsement.minute)
        throw Error("Pindaan substantif memerlukan pengesahan semula Jawatankuasa.");
      next.letters.push({
        number: next.letters.length + 1,
        decisions: next.decisions
          .filter((item) => next.decisionScope.includes(key(item)))
          .map(({ firstConditionAt: _, ...item }) => item),
        signedAt: now,
        templateVersion: context.letterTemplate ?? trainingLetterTemplate,
      });
      next.decisionSigned = true;
      break;
    case "RESPOND":
      if (!next.decisionSigned || !pending.length || response)
        throw Error("Tiada tindakan susulan tersedia.");
      next.response = {
        note: command.note,
        lateScopes: pending
          .filter(
            ({ followUpBy }) =>
              followUpBy &&
              followUpBy <
                new Date(now + 8 * 3_600_000).toISOString().slice(0, 10),
          )
          .map(({ unitId, floorId }) => ({ unitId, floorId })),
        checkedBy: null,
        allowed: false,
        referred: false,
        origin: "APPLICANT",
      };
      break;
    case "CHECK_RESPONSE":
      if (!response || response.checkedBy)
        throw Error("Tiada jawapan menunggu semakan.");
      response.checkedBy = actorId;
      break;
    case "ALLOW_RECONSIDERATION":
      if (
        !response?.checkedBy ||
        response.checkedBy === actorId ||
        response.allowed
      )
        throw Error(
          "Pengesahan susulan perlu dibuat oleh penyelia berasingan.",
        );
      response.allowed = true;
      break;
    case "ISSUE_SECOND": {
      const approved = new Set(
        next.decisions
          .filter((item) => item.outcome === "SK")
          .map(({ unitId }) => unitId),
      );
      if (
        !next.decisionSigned ||
        pending.length ||
        next.invoice ||
        !approved.size ||
        context.feeSen === null ||
        !context.invoiceId
      )
        throw Error("Invois kedua belum boleh dijana.");
      next.invoice = {
        id: context.invoiceId,
        amountSen: context.feeSen * approved.size,
        settled: false,
      };
      break;
    }
    case "SETTLE_SECOND":
      if (!next.invoice) throw Error("Invois kedua belum dijana.");
      next.invoice.settled = true;
      break;
    case "CLOSE":
      if (
        !next.decisionSigned ||
        pending.length ||
        (next.decisions.some(({ outcome }) => outcome === "SK") &&
          !next.invoice?.settled)
      )
        throw Error("Keputusan atau bayaran masih tertunggak.");
      next.closed = true;
      break;
  }
  next.version++;
  return { state: next, changed: true };
}

export function technicalSla(
  closed: boolean,
  deadline: number,
  outstanding: boolean,
  now: number,
) {
  // K07: the deadline is the inclusive last millisecond of day seven (MYT),
  // matching the `now <= referral.deadline` check used when recording comments.
  return !closed && outstanding && now > deadline;
}

export function completionOverdue(
  { closed, referral }: CompletionState,
  now: number,
  department?: TechnicalDepartment,
) {
  return Boolean(
    referral &&
    technicalSla(
      closed,
      referral.deadline,
      referral.departments.some(
        (role) =>
          (!department || department === role) && !referral.comments[role],
      ),
      now,
    ),
  );
}
