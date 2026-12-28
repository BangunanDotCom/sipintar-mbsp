import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decrypt } from "../../apps/api/src/core.js";
import { completionEvent } from "../../packages/shared/src/synthetic-completion-contract.js";
import type { TableData } from "../oracle/snapshot.js";
import expectedHistory from "./expected-history.json" with { type: "json" };
import { reconcileAuditInventory } from "./audit-reconciliation.js";

type Row = Record<string, string | null>;

function requireFixture(condition: unknown, description: string) {
  if (!condition)
    throw Error(`Restored history assertion failed: ${description}.`);
}

function groupBy(rows: Row[], column: string) {
  const groups = new Map<string | null, Row[]>();
  for (const row of rows) {
    const value = row[column];
    const group = groups.get(value) ?? [];
    group.push(row);
    groups.set(value, group);
  }
  return groups;
}

export function assertRestoredHistory(tables: TableData[]) {
  const counts = Object.fromEntries(
    tables.map(({ name, rows }) => [name, rows.length]),
  );
  if (!isDeepStrictEqual(counts, expectedHistory)) {
    const expected: Record<string, number> = expectedHistory;
    const changed = [
      ...new Set([...Object.keys(counts), ...Object.keys(expected)]),
    ].filter((name) => counts[name] !== expected[name]);
    throw Error(
      `Canonical history inventory differs: ${changed
        .map(
          (name) =>
            `${name} expected ${expected[name] ?? "absent"}, got ${counts[name] ?? "absent"}`,
        )
        .join("; ")}`,
    );
  }
  const inventory = new Map(
    tables.map(({ name, columns, rows }) => [
      name,
      rows.map((row) =>
        Object.fromEntries(
          columns.map((column, index) => [column, row[index]]),
        ),
      ),
    ]),
  );
  function table(name: string) {
    const rows = inventory.get(`STL_${name}`);
    if (!rows?.length) throw Error(`Missing populated history table: ${name}.`);
    return rows;
  }

  const identities = table("AUTHENTICATION_IDENTITIES");
  const users = table("USERS");
  const userIds = new Set(users.map(({ ID }) => ID));
  const sessions = table("SESSIONS");
  const factors = table("MFA_FACTORS");
  const recovery = table("RECOVERY_CODES");
  requireFixture(
    ["VERIFY_EMAIL", "RESET_PASSWORD"].every((type) =>
      identities.some(
        ({ PROVIDER, CONSUMED_AT }) => PROVIDER === type && CONSUMED_AT,
      ),
    ) &&
      identities.every(({ USER_ID }) => userIds.has(USER_ID)) &&
      sessions.every(({ USER_ID }) => userIds.has(USER_ID)) &&
      recovery.some(({ USED_AT }) => USED_AT),
    "H01 consumed activation, reset and recovery with retained user references",
  );
  const probeEmail = process.env.STAYLINK_VERIFY_SYNTHETIC_MFA_EMAIL;
  const probeDigest = process.env.STAYLINK_WP02_MFA_DIGEST;
  if (
    !probeEmail?.endsWith("@example.test") ||
    !probeDigest?.match(/^[0-9a-f]{64}$/)
  ) {
    throw Error(
      "Supply the synthetic MFA probe identity, digest and retained key.",
    );
  }
  const probeUser = users.find(({ EMAIL }) => EMAIL === probeEmail);
  const probeFactor = factors.find(({ USER_ID }) => USER_ID === probeUser?.ID);
  requireFixture(
    probeFactor?.VERIFIED === "1" &&
      !!probeFactor.ENCRYPTED_SECRET &&
      createHash("sha256")
        .update(decrypt(probeFactor.ENCRYPTED_SECRET))
        .digest("hex") === probeDigest,
    "H01 retained MFA factor decrypts to the fixture digest",
  );

  const appointments = table("USER_ROLE_ASSIGNMENTS");
  const roleIds = new Set(table("ROLES").map(({ ID }) => ID));
  const permissions = table("PERMISSIONS");
  requireFixture(
    appointments.every(
      ({ USER_ID, ROLE_ID }) => userIds.has(USER_ID) && roleIds.has(ROLE_ID),
    ) &&
      permissions.every(({ ROLE_ID }) => roleIds.has(ROLE_ID)) &&
      ["ACTING", "TEMPORARY"].every((kind) =>
        appointments.some(({ APPOINTMENT_KIND }) => APPOINTMENT_KIND === kind),
      ) &&
      appointments.some(({ STATUS }) => STATUS === "REVOKED") &&
      appointments.some(
        ({ ENDS_AT }) => ENDS_AT && new Date(ENDS_AT).getTime() < Date.now(),
      ),
    "H02 appointment links and acting, temporary, expired and revoked history",
  );
  const districts = new Set(table("DISTRICTS").map(({ ID }) => ID));
  const areas = new Set(table("AREAS").map(({ ID }) => ID));
  const departments = new Set(table("DEPARTMENTS").map(({ ID }) => ID));
  const areaHistory = table("AREA_ASSIGNMENTS");
  requireFixture(
    ["SPU", "SPT", "SPS"].every((id) => districts.has(id)) &&
      appointments.every(
        ({ DISTRICT_ID, DEPARTMENT_ID }) =>
          (!DISTRICT_ID || districts.has(DISTRICT_ID)) &&
          (!DEPARTMENT_ID || departments.has(DEPARTMENT_ID)),
      ) &&
      areaHistory.every(
        ({ AREA_ID, USER_ID }) => areas.has(AREA_ID) && userIds.has(USER_ID),
      ) &&
      areaHistory.some(({ ENDS_AT }) => ENDS_AT),
    "H03 districts and time-bounded area assignments",
  );

  function documentDigests(rows: Row[], allowLegacy: boolean) {
    let verified = 0;
    const mismatches = [];
    for (const row of rows) {
      const actual = row.CONTENT
        ? createHash("sha256")
            .update(Buffer.from(row.CONTENT, "base64"))
            .digest("hex")
        : null;
      if (!actual || actual !== row.SHA256) {
        if (allowLegacy && row.SCAN_STATUS === "LEGACY") {
          mismatches.push({ version: row.VERSION, stored: row.SHA256, actual });
        } else
          throw Error(
            "A restored non-legacy document failed its SHA-256 check.",
          );
      } else verified++;
    }
    if (allowLegacy)
      requireFixture(
        isDeepStrictEqual(mismatches, [
          {
            version: null,
            stored:
              "c49fea7425fa7f8699897a97c159c6690267d9003bb78c53fafa8fc15c325d84",
            actual:
              "1434643e4cacf49f9844b52074abdb282c4ed6751061e127660a25e324efe25d",
          },
        ]),
        "expected LEGACY document mismatch inventory",
      );
    return { verified, legacyMismatch: mismatches.length };
  }
  const companyIds = new Set(table("COMPANIES").map(({ ID }) => ID));
  const reps = table("COMPANY_REPRESENTATIVES");
  const delegation = table("DELEGATION_DOCUMENTS");
  const delegationDigests = documentDigests(delegation, true);
  requireFixture(
    reps.every(
      ({ USER_ID, COMPANY_ID, VERIFIED_DOCUMENT_ID, ID }) =>
        userIds.has(USER_ID) &&
        companyIds.has(COMPANY_ID) &&
        (!VERIFIED_DOCUMENT_ID ||
          delegation.some(
            (row) =>
              row.ID === VERIFIED_DOCUMENT_ID &&
              row.COMPANY_ID === COMPANY_ID &&
              row.REPRESENTATIVE_ID === ID,
          )),
    ) &&
      delegation.some(({ VERSION }) => Number(VERSION) > 1) &&
      table("COMPANY_REP_INVITATIONS").some(
        ({ COMPANY_ID, ACCEPTED_AT }) =>
          companyIds.has(COMPANY_ID) && ACCEPTED_AT,
      ),
    "H04 mandate proof, versions and accepted invitation",
  );

  const drafts = new Map(
    table("APPLICATION_DRAFTS").map((row) => [row.ID, row]),
  );
  const submissions = new Map(
    table("SYNTHETIC_SUBMISSIONS").map((row) => [row.ID, row]),
  );
  const audits = table("AUDIT_LOGS");
  const auditReconciliation = reconcileAuditInventory(audits);
  const corrections = audits.filter(
    ({ ACTION, OUTCOME, METADATA }) =>
      ACTION === "SYNTHETIC_PORTAL_CORRECTION_REQUESTED" &&
      OUTCOME === "SUCCESS" &&
      /^WP02-H05-[12] /.test(JSON.parse(METADATA ?? "{}").reason ?? ""),
  );
  const orderedCorrections = corrections.sort((left, right) =>
    JSON.parse(left.METADATA!).reason.localeCompare(
      JSON.parse(right.METADATA!).reason,
    ),
  );
  const [firstCorrection, secondCorrection] = orderedCorrections;
  const original = submissions.get(firstCorrection?.TARGET);
  const revised = submissions.get(secondCorrection?.TARGET);
  const final = [...submissions.values()].filter(
    ({ PREVIOUS_ID }) => PREVIOUS_ID === revised?.ID,
  );
  requireFixture(
    corrections.length === 2 &&
      original &&
      revised &&
      firstCorrection.ACTIVE_ROLE === "PIC_KAWASAN" &&
      secondCorrection.ACTIVE_ROLE === "PIC_KAWASAN" &&
      firstCorrection.ACTOR_ID === secondCorrection.ACTOR_ID &&
      JSON.parse(firstCorrection.METADATA!).reason.startsWith("WP02-H05-1 ") &&
      JSON.parse(secondCorrection.METADATA!).reason.startsWith("WP02-H05-2 ") &&
      original.PREVIOUS_ID === null &&
      revised.PREVIOUS_ID === original.ID &&
      final.length === 1 &&
      final[0].DRAFT_ID === original.DRAFT_ID &&
      [revised, final[0]].every(
        ({ ACTOR_ID }) => ACTOR_ID === original.ACTOR_ID,
      ),
    "H05 two marked PIC correction decisions and one three-revision applicant lineage",
  );
  requireFixture(
    ["INDIVIDUAL", "COMPANY"].every((capacity) =>
      Array.from(drafts.values()).some(({ CAPACITY }) => CAPACITY === capacity),
    ) &&
      Array.from(submissions.values()).every(
        ({ DRAFT_ID, PREVIOUS_ID, DRAFT_VERSION }) => {
          const parent = submissions.get(PREVIOUS_ID);
          return (
            drafts.has(DRAFT_ID) &&
            (!PREVIOUS_ID ||
              (parent?.DRAFT_ID === DRAFT_ID &&
                Number(parent.DRAFT_VERSION) < Number(DRAFT_VERSION)))
          );
        },
      ) &&
      Array.from(submissions.values()).some(
        ({ PREVIOUS_ID }) => submissions.get(PREVIOUS_ID)?.PREVIOUS_ID,
      ),
    "H05 individual and company drafts with repeated corrections",
  );
  const premises = new Map(
    table("APPLICATION_PREMISES").map((row) => [row.ID, row]),
  );
  const units = new Map(table("PREMISE_UNITS").map((row) => [row.ID, row]));
  const floors = new Map(table("PREMISE_FLOORS").map((row) => [row.ID, row]));
  const floorLinks = groupBy(table("PREMISE_UNIT_FLOORS"), "UNIT_ID");
  const documents = new Map(
    table("APPLICATION_DOCUMENTS").map((row) => [row.ID, row]),
  );
  requireFixture(
    Array.from(units.values()).every(
      ({ PREMISE_ID, DRAFT_ID }) =>
        premises.get(PREMISE_ID)?.DRAFT_ID === DRAFT_ID,
    ) &&
      Array.from(floorLinks.values()).some((links) => links.length > 1) &&
      Array.from(floorLinks.values())
        .flat()
        .every(
          ({ UNIT_ID, FLOOR_ID, DRAFT_ID }) =>
            units.get(UNIT_ID)?.DRAFT_ID === DRAFT_ID &&
            floors.get(FLOOR_ID)?.DRAFT_ID === DRAFT_ID,
        ) &&
      Array.from(documents.values()).every(
        ({ SHA256, VERSION }) =>
          !!SHA256?.match(/^[a-f0-9]{64}$/i) && Number(VERSION) > 0,
      ) &&
      ["CLEAN", "INFECTED", "FAILED"].every((status) =>
        Array.from(documents.values()).some(
          ({ SCAN_STATUS }) => SCAN_STATUS === status,
        ),
      ) &&
      table("DRAFT_DOCUMENT_SCOPES").every(
        ({ DOCUMENT_ID, DRAFT_ID, UNIT_ID, FLOOR_ID }) =>
          documents.get(DOCUMENT_ID)?.DRAFT_ID === DRAFT_ID &&
          (!UNIT_ID || units.get(UNIT_ID)?.DRAFT_ID === DRAFT_ID) &&
          (!FLOOR_ID || floors.get(FLOOR_ID)?.DRAFT_ID === DRAFT_ID),
      ),
    "H06 cross-floor physical units and scoped document metadata",
  );

  const journals = groupBy(
    audits.filter(
      ({ ACTION, OUTCOME }) =>
        ACTION === completionEvent && OUTCOME === "SUCCESS",
    ),
    "TARGET",
  );
  const events = Array.from(journals.values())
    .flat()
    .map((row) => ({
      ACTIVE_ROLE: row.ACTIVE_ROLE,
      event: JSON.parse(row.METADATA ?? "{}") as {
        timestamp: number;
        command: { action: string; decisions?: { outcome: string }[] };
      },
    }));
  requireFixture(
    ["PERANCANG_BANDAR", "KEJURUTERAAN"].every((role) =>
      events.some(
        ({ ACTIVE_ROLE, event }) =>
          ACTIVE_ROLE === role &&
          event.command.action === "COMMENT" &&
          Number.isFinite(event.timestamp),
      ),
    ) && events.some(({ event }) => event.command.action === "RETURN_COMMENT"),
    "H07 both technical departments and returned review history",
  );
  const decisions = events.flatMap(({ event }) =>
    event.command.decisions ? [event.command.decisions] : [],
  );
  const decisionOutcomes = [
    ...new Set(decisions.flat().map(({ outcome }) => outcome)),
  ].sort();
  const markedDecisions = audits.flatMap((row) => {
    if (row.ACTION !== completionEvent || row.OUTCOME !== "SUCCESS") return [];
    const event = JSON.parse(row.METADATA ?? "{}");
    if (
      event.command?.action !== "DECIDE" ||
      !event.command.decisions?.some(
        (decision: { outcome: string; reason: string }) =>
          decision.outcome === "TOLAK" &&
          decision.reason.startsWith("WP02-H08 "),
      )
    )
      return [];
    return [{ row, version: Number(event.version) }];
  });
  requireFixture(
    markedDecisions.length === 1 &&
      markedDecisions.every(
        ({ row, version }) =>
          submissions.has(row.TARGET) &&
          row.ACTIVE_ROLE === "URUS_SETIA_JK" &&
          journals.get(row.TARGET)?.some((entry) => {
            const signed = JSON.parse(entry.METADATA ?? "{}");
            return (
              entry.ACTIVE_ROLE === "PEGAWAI_PENANDATANGAN" &&
              entry.ACTOR_ID !== row.ACTOR_ID &&
              signed.version === version + 1 &&
              signed.command?.action === "SIGN"
            );
          }),
      ),
    "H08 marked TOLAK outcome signed at the next version by a different officer",
  );
  requireFixture(
    ["SK", "SKB", "TANGGUH", "TOLAK"].every((outcome) =>
      decisionOutcomes.includes(outcome),
    ) &&
      decisions.some(
        (items) => new Set(items.map(({ outcome }) => outcome)).size > 1,
      ) &&
      events.some(
        ({ ACTIVE_ROLE, event }) =>
          ACTIVE_ROLE === "PEGAWAI_PENANDATANGAN" &&
          event.command.action === "SIGN",
      ),
    "H08 mixed decisions and independent signer",
  );

  const attachments = table("BKT_ATTACHMENTS");
  const attachmentCases = new Map(
    attachments.map(({ ID, SUBMISSION_ID }) => [ID, SUBMISSION_ID]),
  );
  const bktDigests = documentDigests(attachments, false);
  requireFixture(
    attachments.some(({ SUPERSEDED_AT }) => SUPERSEDED_AT) &&
      table("BKT_PAPER_ATTACHMENTS").every(
        ({ SUBMISSION_ID, ATTACHMENT_ID, PAPER_VERSION }) =>
          attachmentCases.get(ATTACHMENT_ID) === SUBMISSION_ID &&
          Number(PAPER_VERSION) > 0,
      ),
    "H09 historical BKT version and paper binding",
  );

  const invoices = table("SYNTHETIC_INVOICE_VERSIONS");
  const invoiceById = new Map(invoices.map((row) => [row.INVOICE_ID, row]));
  const entries = table("SYNTH_FINANCIAL_ENTRIES");
  const entryById = new Map(entries.map((row) => [row.ID, row]));
  const adjustments = table("SYNTH_FIN_ADJUSTMENTS");
  const recollections = table("SYNTH_RECOLLECTIONS");
  const legacyInvoiceEntries = groupBy(
    entries.filter(({ INVOICE_ID }) => !invoiceById.has(INVOICE_ID)),
    "INVOICE_ID",
  );
  requireFixture(
    invoices.some(({ REPLACES_INVOICE_ID, SUBMISSION_ID, STAGE }) => {
      const replaced = invoiceById.get(REPLACES_INVOICE_ID);
      return (
        replaced?.VOIDED_AT &&
        replaced.SUBMISSION_ID === SUBMISSION_ID &&
        replaced.STAGE === STAGE
      );
    }) &&
      entries.every(({ INVOICE_ID, SUBMISSION_ID, STAGE, AMOUNT_SEN }) => {
        const invoice = invoiceById.get(INVOICE_ID);
        return (
          AMOUNT_SEN !== null &&
          Number.isSafeInteger(Number(AMOUNT_SEN)) &&
          (!invoice ||
            (invoice.SUBMISSION_ID === SUBMISSION_ID &&
              invoice.STAGE === STAGE))
        );
      }) &&
      Array.from(legacyInvoiceEntries.values()).every((group) => {
        const invoice = group.find(({ EVENT }) => EVENT === "INVOICE");
        return (
          !!invoice &&
          submissions.has(invoice.SUBMISSION_ID) &&
          group.every(
            ({ SUBMISSION_ID, STAGE, AMOUNT_SEN }) =>
              SUBMISSION_ID === invoice.SUBMISSION_ID &&
              STAGE === invoice.STAGE &&
              AMOUNT_SEN === invoice.AMOUNT_SEN,
          )
        );
      }) &&
      ["REFUND", "DISPUTE"].every((kind) =>
        adjustments.some(({ KIND }) => KIND === kind),
      ) &&
      adjustments.some(({ EVENT }) => EVENT === "REVERSAL") &&
      [...adjustments, ...recollections].every(
        ({ RECEIPT_ID, SUBMISSION_ID }) =>
          entryById.get(RECEIPT_ID)?.EVENT === "RECEIPT" &&
          entryById.get(RECEIPT_ID)?.SUBMISSION_ID === SUBMISSION_ID,
      ),
    "H10 void and replacement, journal amounts and original receipt binding",
  );
  const reopen = table("SYNTH_REOPEN_LINKS");
  const archiveEvents = audits
    .filter(
      ({ ACTION, OUTCOME }) =>
        ACTION === "SYNTHETIC_ARCHIVE_CONTROL" && OUTCOME === "SUCCESS",
    )
    .map(({ METADATA }) => JSON.parse(METADATA ?? "{}").action);
  requireFixture(
    new Set(reopen.map(({ SUBMISSION_ID }) => SUBMISSION_ID)).size ===
      reopen.length &&
      reopen.every(
        ({ SUBMISSION_ID, SUCCESSOR_DRAFT_ID }) =>
          submissions.has(SUBMISSION_ID) &&
          drafts.has(SUCCESSOR_DRAFT_ID) &&
          submissions.get(SUBMISSION_ID)?.DRAFT_ID !== SUCCESSOR_DRAFT_ID,
      ) &&
      [
        "PLACE_HOLD",
        "RELEASE_HOLD",
        "REQUEST_REOPEN",
        "APPROVE_REOPEN",
        "REQUEST_EXCEPTIONAL_REOPEN",
        "REVIEW_EXCEPTIONAL_REOPEN",
        "APPROVE_EXCEPTIONAL_REOPEN",
      ].every((action) => archiveEvents.includes(action)),
    "H11 archive controls and distinct immutable reopen successor",
  );

  const transfers = table("SYNTH_CASE_TRANSFERS");
  const transferStatuses = [
    ...new Set(transfers.map(({ STATUS }) => STATUS)),
  ].sort();
  requireFixture(
    ["ACCEPTED", "PENDING", "REJECTED"].every((status) =>
      transferStatuses.includes(status),
    ) &&
      transfers.some(
        ({ PHASE, STATUS }) => PHASE === "REGISTERED" && STATUS === "ACCEPTED",
      ) &&
      transfers.every(
        ({
          SUBMISSION_ID,
          SOURCE_DISTRICT,
          TARGET_DISTRICT,
          TARGET_OFFICER_ID,
        }) =>
          submissions.has(SUBMISSION_ID) &&
          districts.has(SOURCE_DISTRICT) &&
          districts.has(TARGET_DISTRICT) &&
          SOURCE_DISTRICT !== TARGET_DISTRICT &&
          userIds.has(TARGET_OFFICER_ID),
      ) &&
      Array.from(groupBy(transfers, "SUBMISSION_ID").values()).some(
        (rows) =>
          rows.length > 1 &&
          new Set(rows.map(({ VERSION }) => VERSION)).size === rows.length,
      ),
    "H12 repeated, pending, accepted and rejected transfers with district and officer links",
  );
  const outbox = table("TRAINING_REMINDER_OUTBOX");
  const dedupeKeys = outbox.flatMap(({ DEDUPE_KEY }) =>
    DEDUPE_KEY ? [DEDUPE_KEY] : [],
  );
  requireFixture(
    new Set(dedupeKeys).size === dedupeKeys.length &&
      ["SENT", "CANCELLED", "UNCERTAIN"].every((status) =>
        outbox.some(({ STATUS }) => STATUS === status),
      ) &&
      table("NOTIFICATIONS").every(({ USER_ID }) => userIds.has(USER_ID)) &&
      table("EMAIL_DELIVERY_LOGS").some(({ SENT_AT }) => SENT_AT),
    "H13 deduplicated outbox and durable delivery outcomes",
  );
  const templateIds = new Set(
    table("TEMPLATE_DEFINITIONS").map(({ ID }) => ID),
  );
  const configHistory = groupBy(table("CONFIGURATION_VERSIONS"), "KEY");
  requireFixture(
    table("TEMPLATE_VERSIONS").every(
      ({ TEMPLATE_ID, VERSION }) =>
        templateIds.has(TEMPLATE_ID) && Number(VERSION) > 0,
    ) &&
      table("SYSTEM_CONFIGURATIONS").every(({ KEY, VALUE }) => {
        const latest = configHistory
          .get(KEY)
          ?.sort((left, right) =>
            (right.CREATED_AT ?? "").localeCompare(left.CREATED_AT ?? ""),
          )[0];
        return (
          VALUE &&
          latest?.VALUE &&
          isDeepStrictEqual(JSON.parse(VALUE), JSON.parse(latest.VALUE))
        );
      }),
    "H14 versioned templates and latest canonical JSON configuration",
  );
  requireFixture(
    audits.some(({ OUTCOME }) => OUTCOME === "DENIED") &&
      Array.from(journals.values()).some((journal) => journal.length >= 501),
    "H15 denied actions and retained long journal",
  );

  return {
    mfaVerified: true,
    auditReconciliation,
    h08CaseId: markedDecisions[0].row.TARGET!,
    markedCorrectionRevisions: 3,
    markedSignedRejections: 1,
    delegationDigests,
    bktDigests,
    decisionOutcomes,
    transferStatuses,
  };
}
