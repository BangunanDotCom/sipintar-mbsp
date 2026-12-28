import { eligibleCaseRecipient } from "../apps/api/src/oracle-lab/training-case-reminders";
import { createOracleCompletionRuntime } from "../apps/api/src/oracle/completion-runtime";
import { postgresCompletion } from "../apps/api/src/oracle-lab/completion-repository";
import { mockInvoiceSchema } from "../apps/api/src/synthetic-billing";
import { reconcileSyntheticLedger } from "../apps/api/src/oracle-lab/synthetic-financial-reconciliation";
import { createOracleTrainingReminders } from "../apps/api/src/oracle/training-reminders";
import { deliverTrainingReminders } from "../apps/api/src/oracle-lab/training-reminders";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import argon2 from "argon2";
import { createHmac, randomUUID } from "node:crypto";
import { parse } from "dotenv";
import { scanDelegationDocument } from "../apps/api/src/delegation-scan-worker";
import { createOracleDelegationScanner } from "../apps/api/src/oracle/delegation-scan";
import * as financialJournal from "../apps/api/src/synthetic-financial-journal";
import { describe, expect, it, vi } from "vitest";
import { buildApp, buildOracleLabApp } from "../apps/api/src/app";
import { postgresAuth } from "../apps/api/src/auth-repository";
import { db, encrypt, hash, origin } from "../apps/api/src/core";
import { queryRows, timestamp } from "../apps/api/src/oracle/query";
import { oracleConfig } from "../apps/api/src/oracle/config";
import { createOraclePool } from "../apps/api/src/oracle/pool";
import { createOracleRepositories } from "../apps/api/src/oracle/provider";
import { seed } from "../prisma/seed";
import { migrateOracle } from "../scripts/oracle/migrations";
import { prepareOracleLab } from "../scripts/oracle/lab";
import { trainingPersonas } from "../scripts/uat-preflight-kit";
import { emptyPremises } from "../packages/shared/src/premises";
import { authorityDenialActions } from "../apps/api/src/synthetic-authority-denial";
import { completionEvent } from "../packages/shared/src/synthetic-completion-contract";

const root = "/api/synthetic-portal";
const variants = [
  {
    name: "Oracle",
    enabled:
      !!process.env.ORACLE_LAB_COMPLETION_OWNER_ENV &&
      !!process.env.ORACLE_LAB_COMPLETION_RUNTIME_ENV,
  },
  {
    name: "PostgreSQL",
    enabled: process.env.STAYLINK_TEST_COMPLETION_PARITY === "true",
  },
];
for (const { name, enabled } of variants) {
  describe.skipIf(!enabled)(`${name} Issue #68 completion API`, () => {
    const capacities =
      name === "Oracle" && !process.env.ORACLE_P0_SCANNER_ENV
        ? (["INDIVIDUAL"] as const)
        : (["INDIVIDUAL", "COMPANY"] as const);
    it.each(capacities)(
      "preserves the full published %s contract, role boundaries and closure",
      async (capacity) => {
        const oracle = name === "Oracle";
        const suffix = process.env.STAYLINK_COMPLETION_PARITY_DB_SUFFIX;
        if (suffix !== undefined && !/^[a-f0-9]{6}$/.test(suffix))
          throw Error("Invalid isolated completion parity database suffix.");
        const postgresName = `staylink_issue62_personal_completionparity${suffix ?? ""}_test`;
        const ownerEnv = oracle
          ? parse(await readFile(process.env.ORACLE_LAB_COMPLETION_OWNER_ENV!))
          : undefined;
        const ownerPool = ownerEnv
          ? await createOraclePool(oracleConfig(ownerEnv, "install"))
          : undefined;
        const runtime = oracle
          ? await createOraclePool(
              oracleConfig(
                parse(
                  await readFile(
                    process.env.ORACLE_LAB_COMPLETION_RUNTIME_ENV!,
                  ),
                ),
                "runtime",
              ),
            )
          : undefined;
        try {
          if (ownerPool && ownerEnv) {
            await ownerPool.use((connection) =>
              migrateOracle(connection, true),
            );
            await prepareOracleLab({
              ...ownerEnv,
              ORACLE_LAB_ENABLE_AUTH: "true",
              ORACLE_LAB_ENABLE_ADMIN: "true",
              ORACLE_LAB_ENABLE_APPLICANTS: "true",
              ORACLE_LAB_ENABLE_DRAFTS: "true",
              ORACLE_LAB_ENABLE_SUBMISSIONS: "true",
              ORACLE_LAB_ENABLE_COMPLETION: "true",
              ORACLE_LAB_ENABLE_FINANCIAL_ADJUSTMENTS: "true",
              ORACLE_LAB_ENABLE_DASHBOARD: "true",
            });
            vi.stubEnv("NODE_ENV", "test");
            vi.stubEnv("STAYLINK_DEMO_HOST", "false");
            vi.stubEnv("STAYLINK_ORACLE_LAB_SYNTHETIC", "true");
          } else {
            const url = new URL(process.env.TEST_DATABASE_URL!);
            if (
              url.protocol !== "postgresql:" ||
              url.hostname !== "127.0.0.1" ||
              url.port !== "5432" ||
              url.pathname !== "/" + postgresName ||
              url.href !== process.env.DATABASE_URL ||
              url.search ||
              url.hash
            )
              throw Error(
                "PostgreSQL completion parity requires its dedicated loopback database.",
              );
            const [actual] = await db.$queryRaw<
              { name: string }[]
            >`SELECT current_database()::text AS name`;
            if (actual?.name !== postgresName)
              throw Error("Unexpected completion parity database.");
            await seed();
            vi.stubEnv("NODE_ENV", "development");
            vi.stubEnv("STAYLINK_DEMO_HOST", "true");
          }
          vi.stubEnv("STAYLINK_SYNTHETIC_CASE_TRANSFERS", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_REGISTERED_TRANSFERS", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_COMPLETION", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_LEDGER_BACKFILL", "false");
          vi.stubEnv("STAYLINK_SYNTHETIC_BKT", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_RECORDS", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_REOPEN", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_RETENTION_DAYS", "1");
          vi.stubEnv("STAYLINK_SYNTHETIC_APPOINTMENT_CONFLICTS", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_REMINDERS", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_PORTAL", "true");
          vi.stubEnv("STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN", "1234");
          vi.stubEnv("STAYLINK_SYNTHETIC_DISTRICT", "SPU");
          const oracleRepositories =
            runtime && createOracleRepositories(runtime);
          const auth = oracleRepositories
            ? oracleRepositories.auth
            : postgresAuth;
          const kitDirectory =
            capacity === "INDIVIDUAL"
              ? process.env.STAYLINK_COMPLETION_PARITY_KIT_DIR
              : undefined;
          const historicalDecision = process.env.STAYLINK_WP02_H08 === "true";
          if (historicalDecision && (oracle || capacity !== "INDIVIDUAL" || kitDirectory || !suffix)) {
            throw Error(
              "Generate H08 with a dedicated PostgreSQL individual fixture and no browser kit.",
            );
          }
          const browserAccounts: {
            label: string;
            id: string;
            role: string;
            email: string;
            password: string;
            mfaSecretBase32?: string;
          }[] = [];
          const actor = async (
            role: string,
            districtId: string | null = "SPU",
            label?: string,
          ) => {
            const raw = randomUUID();
            const email = `${raw}@example.test`;
            const password = kitDirectory
              ? randomUUID() + "!Stl"
              : "unused-fixture";
            const user = await auth.register({
              email,
              name: "Akaun Sintetik Penyelesaian",
              phone: "0100000000",
              identificationHash: hash(raw),
              identificationEncrypted: "fixture-encrypted",
              identificationMasked: "1234",
              passwordHash: kitDirectory
                ? await argon2.hash(password)
                : password,
              consentAt: new Date(),
            });
            const officer = role !== "PEMOHON" && role !== "WAKIL_SYARIKAT";
            if (ownerPool) {
              await ownerPool.transaction(async (connection) => {
                await connection.execute(
                  "UPDATE STL_USERS SET EMAIL_VERIFIED=1,KIND=:kind WHERE ID=:id",
                  { id: user.id, kind: officer ? "OFFICER" : "APPLICANT" },
                );
                if (role !== "PEMOHON")
                  await connection.execute(
                    `INSERT INTO STL_USER_ROLE_ASSIGNMENTS (ID,USER_ID,ROLE_ID,DISTRICT_ID,REFERENCE)
                 VALUES (:id,:userId,:role,:districtId,'Issue 68 synthetic parity')`,
                    { id: randomUUID(), userId: user.id, role, districtId },
                  );
              });
            } else {
              await db.user.update({
                where: { id: user.id },
                data: {
                  emailVerified: true,
                  kind: officer ? "OFFICER" : "APPLICANT",
                  ...(role !== "PEMOHON" && {
                    roles: {
                      create: {
                        roleId: role,
                        districtId,
                        reference: "Issue 68 synthetic parity",
                      },
                    },
                  }),
                },
              });
            }
            if (kitDirectory && label) {
              // Base32 test secret with 128 bits of entropy held only in the local kit.
              const mfaSecretBase32 = officer
                ? new (await import("otpauth")).Secret({ size: 16 }).base32
                : undefined;
              if (mfaSecretBase32) {
                await auth.setFactor(user.id, encrypt(mfaSecretBase32));
                if (ownerPool) {
                  await ownerPool.transaction((c) =>
                    c.execute(
                      "UPDATE STL_MFA_FACTORS SET VERIFIED=1 WHERE USER_ID=:id",
                      { id: user.id },
                    ),
                  );
                } else {
                  await db.mfaFactor.update({
                    where: { userId: user.id },
                    data: { verified: true },
                  });
                }
              }
              browserAccounts.push({
                label,
                id: user.id,
                role,
                email,
                password,
                mfaSecretBase32,
              });
            }
            const csrf = randomUUID();
            await auth.createSession({
              id: hash(raw),
              userId: user.id,
              csrfHash: hash(csrf),
              expiresAt: new Date(Date.now() + 3_600_000),
              mfaVerified: true,
            });
            await auth.switchRole(hash(raw), role);
            return {
              userId: user.id,
              cookie: "staylink=" + raw,
              origin,
              "x-csrf-token": csrf,
            };
          };
          const authorityCheck = process.env.STAYLINK_WP02_AUTHORITY_ORACLE === "true" &&
            oracle && capacity === "INDIVIDUAL";
          const senior = authorityCheck ? await actor("PEGAWAI_KEWANGAN_KANAN") : undefined;
          const director = authorityCheck ? await actor("PENGARAH_BANGUNAN") : undefined;
          const auditAdmin = authorityCheck ? await actor("PENTADBIR_ICT", null) : undefined;
          const owner = await actor("PEMOHON", null, "pemohon");
          const other = await actor("PEMOHON");
          const pic = await actor("PIC_KAWASAN", "SPU", "pic-spu");
          const spt = await actor("PIC_KAWASAN", "SPT", "pic-spt");
          const ppsk = await actor("PPSK", "SPU", "ppsk");
          const planning = await actor("PERANCANG_BANDAR", "SPU", "perancang");
          const engineering = await actor(
            "KEJURUTERAAN",
            "SPU",
            "kejuruteraan",
          );
          const council = await actor("URUS_SETIA_JK", "SPU", "urus-setia");
          const signer = await actor(
            "PEGAWAI_PENANDATANGAN",
            "SPU",
            "penandatangan",
          );
          const financeOfficer = await actor("KEWANGAN", "SPU", "kewangan");
          const recordsOfficer = await actor("REKOD", "SPU", "rekod");
          const sps = kitDirectory
            ? await actor("PIC_KAWASAN", "SPS", "pic-sps")
            : undefined;
          if (kitDirectory) {
            const personas = trainingPersonas("staylink_issue62_personal_completionci_test");
            for (const { role, district, label } of personas) {
              if (!browserAccounts.some((account) => account.label === label))
                await actor(role, district, label);
            }
            expect(browserAccounts.map(({ label, role }) => ({ label, role })).sort(
              (left, right) => left.label.localeCompare(right.label),
            )).toEqual(personas.map(({ label, role }) => ({ label, role })).sort(
              (left, right) => left.label.localeCompare(right.label),
            ));
          }
          vi.stubEnv("STAYLINK_SYNTHETIC_PIC_ID", pic.userId);
          vi.stubEnv("STAYLINK_SYNTHETIC_SUPERVISOR_ID", ppsk.userId);
          vi.stubEnv("STAYLINK_PERSONAL_PIC_SPT_ID", spt.userId);
          vi.stubEnv(
            "STAYLINK_PERSONAL_PIC_SPS_ID",
            sps?.userId ?? randomUUID(),
          );
          vi.stubEnv(
            "STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS",
            JSON.stringify({
              PERANCANG_BANDAR: planning.userId,
              KEJURUTERAAN: engineering.userId,
              URUS_SETIA_JK: council.userId,
              PEGAWAI_PENANDATANGAN: signer.userId,
              KEWANGAN: financeOfficer.userId,
              REKOD: recordsOfficer.userId,
              PEGAWAI_KEWANGAN_KANAN: senior?.userId ?? browserAccounts.find(({ label }) => label === "kewangan-kanan")?.id,
              PENGARAH_BANGUNAN: director?.userId ?? browserAccounts.find(({ label }) => label === "pengarah")?.id,
            }),
          );
          async function writeKit(draft: string, id: string) {
            if (kitDirectory) {
              const kit = {
                accounts: browserAccounts,
                scenarios: [
                  {
                    id: "single-unit",
                    submissionId: id,
                    draftPath: `/permohonan/draf/${draft}/semakan`,
                  },
                ],
              };
              const config = [
                "STAYLINK_SYNTHETIC_PORTAL=true",
                "STAYLINK_SYNTHETIC_COMPLETION=true",
                "STAYLINK_SYNTHETIC_BKT=true",
                "STAYLINK_SYNTHETIC_RECORDS=true",
                "STAYLINK_SYNTHETIC_SECOND_UNIT_FEE_SEN=1234",
                "STAYLINK_SYNTHETIC_DISTRICT=SPU",
                `STAYLINK_SYNTHETIC_PIC_ID=${pic.userId}`,
                `STAYLINK_SYNTHETIC_SUPERVISOR_ID=${ppsk.userId}`,
                `STAYLINK_PERSONAL_PIC_SPT_ID=${spt.userId}`,
                `STAYLINK_PERSONAL_PIC_SPS_ID=${process.env.STAYLINK_PERSONAL_PIC_SPS_ID}`,
                `STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS=${process.env.STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS}`,
              ];
              const prefix = join(kitDirectory, name.toLowerCase());
              await writeFile(prefix + ".json", JSON.stringify(kit), {
                mode: 0o600,
                flag: "wx",
              });
              await writeFile(prefix + ".env", config.join("\n") + "\n", {
                mode: 0o600,
                flag: "wx",
              });
            }
          }

          const app = oracleRepositories
            ? await buildOracleLabApp(oracleRepositories)
            : await buildApp();
          try {
            let companyId: string | undefined;
            let proofId: string | undefined;
            if (capacity === "COMPANY") {
              const company = await app.inject({
                method: "POST",
                url: "/api/companies",
                headers: owner,
                payload: {
                  name: "Syarikat penyelesaian sintetik",
                  registrationNumber: randomUUID().slice(0, 20),
                  address: "Alamat sintetik",
                  phone: "0100000000",
                  email: "fixture@example.test",
                  authorityType: "PENGARAH",
                },
              });
              expect(company.statusCode, company.body).toBe(201);
              companyId = company.json().id;
              const membership = await app.inject({
                url: "/api/companies",
                headers: owner,
              });
              const [{ id: representativeId }] = membership.json();
              const upload = await app.inject({
                method: "POST",
                url: `/api/companies/${companyId}/documents`,
                headers: owner,
                payload: {
                  fileName: "completion.pdf",
                  content: Buffer.from(
                    "%PDF-1.4\nCompany completion fixture\n%%EOF",
                  ).toString("base64"),
                },
              });
              expect(upload.statusCode, upload.body).toBe(200);
              const documentId: string = upload.json().id;
              proofId = documentId;
              const scanner = {
                scan: async () => ({
                  status: "CLEAN" as const,
                  engine: "synthetic",
                }),
              };
              if (ownerPool) {
                const worker = await createOraclePool(
                  oracleConfig(
                    parse(await readFile(process.env.ORACLE_P0_SCANNER_ENV!)),
                    "runtime",
                  ),
                );
                try {
                  expect(
                    await createOracleDelegationScanner(worker).scan(
                      scanner,
                      documentId,
                    ),
                  ).toBe(true);
                } finally {
                  await worker.close();
                }
              } else
                expect(
                  await scanDelegationDocument(db, scanner, documentId),
                ).toBe(true);
              const verifier = await actor("PIC_KAWASAN", null);
              const verified = await app.inject({
                method: "POST",
                url: `/api/representations/${representativeId}/verify`,
                headers: verifier,
                payload: {
                  status: "VERIFIED",
                  reason: "Semakan bukti wakil sintetik",
                  documentId,
                  expectedRevision: 1,
                },
              });
              expect(verified.statusCode, verified.body).toBe(200);
              if (ownerPool)
                await ownerPool.transaction(async (connection) => {
                  await connection.execute(
                    `INSERT INTO STL_USER_ROLE_ASSIGNMENTS (ID,USER_ID,ROLE_ID,REFERENCE)
                VALUES(:id,:userId,'WAKIL_SYARIKAT','Issue 68 synthetic parity')`,
                    { id: randomUUID(), userId: owner.userId },
                  );
                });
              else
                await db.userRoleAssignment.create({
                  data: {
                    userId: owner.userId,
                    roleId: "WAKIL_SYARIKAT",
                    reference: "Issue 68 synthetic parity",
                  },
                });
              const switched = await app.inject({
                method: "POST",
                url: "/api/auth/role",
                headers: owner,
                payload: { roleId: "WAKIL_SYARIKAT" },
              });
              expect(switched.statusCode, switched.body).toBe(200);
            }
            const create = await app.inject({
              method: "POST",
              url: "/api/application-drafts",
              headers: owner,
              payload: {
                capacity,
                ...(companyId && { companyId }),
                notes: "Permohonan sintetik kesetaraan Issue 68",
              },
            });
            expect(create.statusCode, create.body).toBe(201);
            const draft = create.json().id;
            const draftPath = "/api/application-drafts/" + draft;
            const put = (suffix: string, payload: object) =>
              app.inject({
                method: "PUT",
                url: draftPath + suffix,
                headers: owner,
                payload,
              });
            const dashboard = await app.inject({
              url: "/api/dashboard",
              headers: owner,
            });
            expect(dashboard.json().training).toEqual({
              review: true,
              caseTransfers: true,
              completion: true,
              reminders: true,
            });
            const premisesInput = {
              version: 1,
              action: "CONTINUE",
              premises: {
                ...emptyPremises,
                address: "Alamat latihan",
                postcode: "14000",
                lotNumber: "1",
                locality: "Latihan",
                districtId: "SPU",
                latitude: 5.4,
                longitude: 100.4,
                buildingType: "Kedai",
                currentUse: "Kedai",
                involvedFloors: 4,
                totalRooms: 8,
                accommodationUnits: 1,
                floorAreaSqm: 200,
                proposedWorkers: 16,
                certificateType: "NOT_APPLICABLE",
              },
            };
            const premises = await put("/premises", premisesInput);
            expect(premises.statusCode, premises.body).toBe(200);
            if (capacity === "INDIVIDUAL") {
              const stale = await app.inject({
                method: "POST",
                url: "/api/application-drafts",
                headers: owner,
                payload: { capacity },
              });
              expect(stale.statusCode, stale.body).toBe(201);
              const staleId = stale.json().id;
              const ready = await app.inject({
                method: "PUT",
                url: `/api/application-drafts/${staleId}/premises`,
                headers: owner,
                payload: premisesInput,
              });
              expect(ready.statusCode, ready.body).toBe(200);
              const old = new Date(Date.now() - 61 * 86_400_000);
              if (ownerPool)
                await ownerPool.transaction((c) =>
                  c.execute(
                    "UPDATE STL_APPLICATION_DRAFTS SET UPDATED_AT=:old WHERE ID=:id",
                    { old: timestamp(old), id: staleId },
                  ),
                );
              else
                await db.applicationDraft.update({
                  where: { id: staleId },
                  data: { updatedAt: old },
                });
              const staleList = await app.inject({
                url: root + "/inactive-drafts",
                headers: ppsk,
              });
              expect(staleList.statusCode, staleList.body).toBe(200);
              const staleRow = staleList
                .json()
                .drafts.find((item: { id: string }) => item.id === staleId);
              expect(staleRow).toBeDefined();
              const remind = () =>
                app.inject({
                  method: "POST",
                  url: `${root}/inactive-drafts/${staleId}/remind`,
                  headers: ppsk,
                  payload: { version: staleRow.version },
                });
              const requests = await Promise.all([remind(), remind()]);
              expect(requests.map((r) => r.statusCode)).toEqual([200, 200]);
              expect(requests.map((r) => r.json().queued).sort()).toEqual([
                false,
                true,
              ]);
              const denied = await app.inject({
                method: "POST",
                url: `${root}/inactive-drafts/${staleId}/remind`,
                headers: pic,
                payload: { version: staleRow.version },
              });
              expect(denied.statusCode).toBe(403);
              const list = await app.inject({
                url: "/api/application-drafts",
                headers: owner,
              });
              expect(
                list.json().find((item: { id: string }) => item.id === staleId)
                  ?.inactivity?.reviewDue,
              ).toBe(true);
            }
            if (capacity === "INDIVIDUAL") {
              const editor = await actor("PENTADBIR_TEMPLAT", null);
              const list = await app.inject({
                url: "/api/templates",
                headers: editor,
              });
              expect(list.statusCode, list.body).toBe(200);
              const template = await app.inject({
                method: "POST",
                url: "/api/templates",
                headers: editor,
                payload: {
                  name: "Pratonton sintetik konsolidasi",
                  category: list.json()[0].category,
                  content: "Templat latihan versi pertama",
                },
              });
              expect(template.statusCode, template.body).toBe(200);
              const listed = (
                await app.inject({ url: "/api/templates", headers: editor })
              )
                .json()
                .find((item: { id: string }) => item.id === template.json().id);
              const preview = await app.inject({
                url: `/api/template-versions/${listed.versions[0].id}/preview`,
                headers: editor,
              });
              expect(preview.statusCode, preview.body.slice(0, 120)).toBe(200);
              expect(preview.headers["content-digest"]).toMatch(/^sha-256=:/);
              const ict = await actor("PENTADBIR_ICT", null);
              const applicantActor = await actor("PIC_KAWASAN", "SPT");
              const appointment = () =>
                app.inject({
                  method: "POST",
                  url: `/api/admin/users/${applicantActor.userId}/roles`,
                  headers: ict,
                  payload: {
                    roleId: "PIC_KAWASAN",
                    departmentId: "BANGUNAN",
                    districtId: "SPU",
                    startsAt: new Date().toISOString(),
                    reference: "Pelantikan latihan serentak",
                  },
                });
              const updates = await Promise.all([appointment(), appointment()]);
              expect(
                updates.map((r) => r.statusCode).sort(),
                updates.map((r) => r.body).join("\n"),
              ).toEqual([200, 409]);
              const roleId = updates
                .find((r) => r.statusCode === 200)!
                .json().id;
              const revoke = () =>
                app.inject({
                  method: "DELETE",
                  url: `/api/admin/appointments/${roleId}`,
                  headers: ict,
                });
              expect((await revoke()).statusCode).toBe(200);
              expect((await revoke()).statusCode).toBe(200);
              expect(
                (
                  await app.inject({
                    url: "/api/dashboard",
                    headers: applicantActor,
                  })
                ).statusCode,
              ).toBe(401);
            }
            const floors = await put("/floors", {
              version: 2,
              floors: ["A", "B", "C", "D"].map((floorLabel) => ({
                floorLabel,
                rooms: 2,
                beds: 4,
                workers: 4,
                areaSqm: 50,
                facilities: {
                  toilets: 1,
                  bathrooms: 1,
                  sinks: 1,
                  diningTables: 1,
                  diningChairs: 4,
                  fireExtinguishers: 1,
                },
              })),
            });
            expect(floors.statusCode, floors.body).toBe(200);
            const floorIds = floors
              .json()
              .floors.map(({ id }: { id: string }) => id);
            const units = await put("/units", {
              version: 3,
              units: [{ unitLabel: "Unit A", floorIds }],
            });
            expect(units.statusCode, units.body).toBe(200);
            const appUrl = root + "/drafts/" + draft;
            const current = await app.inject({ url: appUrl, headers: owner });
            expect(current.statusCode).toBe(200);
            const initial = current.json();
            const evidence = await app.inject({
              method: "POST",
              url: appUrl + "/evidence",
              headers: owner,
              payload: { version: initial.draftVersion, verdict: "CLEAN" },
            });
            expect(evidence.statusCode).toBe(200);
            const ready = await app
              .inject({ url: appUrl, headers: owner })
              .then((r) => r.json());
            const submission = {
              version: ready.draftVersion,
              key: randomUUID(),
              accepted: true,
              declarationVersion: ready.declaration.version,
              policyFingerprint: ready.policyFingerprint,
              previousId: null,
            };
            const submit = () =>
              app.inject({
                method: "POST",
                url: appUrl + "/submit",
                headers: owner,
                payload: submission,
              });
            if (proofId) {
              if (ownerPool) {
                await ownerPool.use((connection) =>
                  connection.execute(
                    `CREATE TRIGGER STL_LAB_SUBMIT_PAUSE BEFORE INSERT ON STL_AUDIT_LOGS FOR EACH ROW
                   BEGIN IF :NEW.ACTION='SYNTHETIC_SUBMISSION_CAPTURED' THEN DBMS_SESSION.SLEEP(3); END IF; END;`,
                  ),
                );
              } else {
                await db.$executeRaw`CREATE FUNCTION p0_delay_capture() RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN IF NEW.action='SYNTHETIC_SUBMISSION_CAPTURED' THEN PERFORM pg_sleep(3); END IF; RETURN NEW; END $$`;
                await db.$executeRaw`CREATE TRIGGER p0_delay_capture BEFORE INSERT ON audit_logs
                  FOR EACH ROW EXECUTE FUNCTION p0_delay_capture()`;
              }
              try {
                const expiresAt = new Date(Date.now() + 2200);
                if (ownerPool)
                  await ownerPool.transaction((c) =>
                    c.execute(
                      "UPDATE STL_DELEGATION_DOCUMENTS SET SCAN_VALID_UNTIL=:expiresAt WHERE ID=:id",
                      { expiresAt: timestamp(expiresAt), id: proofId },
                    ),
                  );
                else
                  await db.delegationDocument.update({
                    where: { id: proofId },
                    data: { scanValidUntil: expiresAt },
                  });
                const start = Date.now();
                const rejected = await submit();
                expect(rejected.statusCode, rejected.body).toBe(409);
                expect(Date.now() - start).toBeGreaterThanOrEqual(2900);
                if (ownerPool) {
                  const counts = await ownerPool.use(
                    async (c) =>
                      (
                        await queryRows<{ N: number; A: number }>(
                          c,
                          `SELECT (SELECT COUNT(*) FROM STL_SYNTHETIC_SUBMISSIONS WHERE DRAFT_ID=:draft) N,
                     (SELECT COUNT(*) FROM STL_AUDIT_LOGS WHERE ACTOR_ID=:actor AND ACTION='SYNTHETIC_SUBMISSION_CAPTURED') A FROM DUAL`,
                          { draft, actor: owner.userId },
                        )
                      )[0],
                  );
                  expect(counts).toEqual({ N: 0, A: 0 });
                } else {
                  expect(
                    await db.syntheticSubmission.count({
                      where: { draftId: draft },
                    }),
                  ).toBe(0);
                  expect(
                    await db.auditLog.count({
                      where: {
                        actorId: owner.userId,
                        action: "SYNTHETIC_SUBMISSION_CAPTURED",
                      },
                    }),
                  ).toBe(0);
                }
              } finally {
                if (ownerPool)
                  await ownerPool.use((c) =>
                    c.execute("DROP TRIGGER STL_LAB_SUBMIT_PAUSE"),
                  );
                else {
                  await db.$executeRaw`DROP TRIGGER p0_delay_capture ON audit_logs`;
                  await db.$executeRaw`DROP FUNCTION p0_delay_capture()`;
                }
              }
              const scanner = {
                scan: async () => ({
                  status: "CLEAN" as const,
                  engine: "synthetic",
                }),
              };
              if (ownerPool) {
                const worker = await createOraclePool(
                  oracleConfig(
                    parse(await readFile(process.env.ORACLE_P0_SCANNER_ENV!)),
                    "runtime",
                  ),
                );
                try {
                  expect(
                    await createOracleDelegationScanner(worker).scan(
                      scanner,
                      proofId,
                    ),
                  ).toBe(true);
                } finally {
                  await worker.close();
                }
              } else
                expect(await scanDelegationDocument(db, scanner, proofId)).toBe(
                  true,
                );
            }
            const submitted = await submit();
            expect(submitted.statusCode, submitted.body).toBe(200);
            const { id } = submitted.json();
            const review = root + "/reviews/" + id;
            const completion = root + "/completion/" + id;
            // Model distinct clients for the multi-role journey. The simulated
            // future SLA probes also need their own clock domain for rate limits.
            const clients = new Map<object, string>();
            const post = (
              url: string,
              headers: typeof owner,
              payload: object,
            ) => {
              if (!clients.has(headers)) clients.set(headers, `192.0.2.${clients.size + 1}`);
              return app.inject({ method: "POST", url, headers, payload, remoteAddress: clients.get(headers) });
            };
            let offset = 0;
            const command = (
              headers: typeof owner,
              version: number,
              action: string,
              other = {},
            ) =>
              post(completion, headers, {
                version: version + offset,
                command: { action, ...other },
              });
            if (
              capacity === "INDIVIDUAL" &&
              process.env.STAYLINK_COMPLETION_VERIFY_CORRECTION === "true"
            ) {
              async function requestCorrection(caseId: string) {
                const response = await post(root + "/reviews/" + caseId, pic, {
                  action: "REQUEST_CORRECTION",
                  version: 1,
                  reason: "Sila semak draf latihan",
                });
                expect(response.statusCode, response.body).toBe(200);
              }
              async function resubmit(previousId: string) {
                const info = (
                  await app.inject({ url: appUrl, headers: owner })
                ).json();
                const edited = await app.inject({
                  method: "PATCH",
                  url: "/api/application-drafts/" + draft,
                  headers: owner,
                  payload: {
                    version: info.draftVersion,
                    capacity: "INDIVIDUAL",
                    notes: "Pembetulan sintetik " + previousId,
                  },
                });
                expect(edited.statusCode, edited.body).toBe(200);
                const updated = (
                  await app.inject({ url: appUrl, headers: owner })
                ).json();
                const sent = await post(appUrl + "/submit", owner, {
                  ...submission,
                  version: updated.draftVersion,
                  previousId,
                  key: randomUUID(),
                });
                expect(sent.statusCode, sent.body).toBe(200);
                return sent.json().id as string;
              }
              async function deliverCorrections(
                caseId: string,
                sent: string[],
              ) {
                const key = `CASE_CORRECTION:${caseId}:once`;
                if (ownerPool)
                  await ownerPool.transaction((c) =>
                    c.execute(
                      `UPDATE STL_TRAINING_REMINDER_OUTBOX
                  SET AVAILABLE_AT=TO_TIMESTAMP_TZ('1970-01-01 00:00:00 +00:00','YYYY-MM-DD HH24:MI:SS TZH:TZM')
                  WHERE DEDUPE_KEY=:key`,
                      { key },
                    ),
                  );
                else
                  await db.trainingReminderOutbox.update({
                    where: { dedupeKey: key },
                    data: { availableAt: new Date(0) },
                  });
                const queuedId = ownerPool
                  ? (
                      await ownerPool.use((c) =>
                        queryRows<{ ID: string }>(
                          c,
                          "SELECT ID FROM STL_TRAINING_REMINDER_OUTBOX WHERE DEDUPE_KEY=:key",
                          { key },
                        ),
                      )
                    )[0]?.ID
                  : (
                      await db.trainingReminderOutbox.findUniqueOrThrow({
                        where: { dedupeKey: key },
                      })
                    ).id;
                expect(queuedId).toBeTruthy();
                const email =
                  owner.cookie.slice("staylink=".length) + "@example.test";
                const sender = async (message: {
                  to: string;
                  messageId: string;
                }) => {
                  if (
                    message.to === email &&
                    message.messageId ===
                      `<staylink-training-${queuedId}@example.test>`
                  )
                    sent.push(message.messageId);
                };
                if (ownerPool) {
                  const worker = await createOraclePool(
                    oracleConfig(
                      parse(
                        await readFile(process.env.ORACLE_CONSOL_WORKER_ENV!),
                      ),
                      "runtime",
                    ),
                  );
                  try {
                    await createOracleTrainingReminders(worker).deliver(sender);
                  } finally {
                    await worker.close();
                  }
                  const [row] = await ownerPool.use((c) =>
                    queryRows<{ STATUS: string }>(
                      c,
                      "SELECT STATUS FROM STL_TRAINING_REMINDER_OUTBOX WHERE DEDUPE_KEY=:key",
                      { key },
                    ),
                  );
                  return row.STATUS;
                }
                await deliverTrainingReminders(sender);
                return (
                  await db.trainingReminderOutbox.findUniqueOrThrow({
                    where: { dedupeKey: key },
                  })
                ).status;
              }
              const sent: string[] = [];
              await requestCorrection(id);
              expect(await deliverCorrections(id, sent)).toBe("SENT");
              const corrected = await resubmit(id);
              await requestCorrection(corrected);
              await resubmit(corrected);
              expect(await deliverCorrections(corrected, sent)).toBe(
                "CANCELLED",
              );
              expect(sent).toHaveLength(1);
              return;
            }
            const precheck = await post(review + "/precheck", pic, {
              version: 1,
              mode: "AUTO",
            });
            expect(precheck.statusCode, precheck.body).toBe(200);
            const manual = await post(review + "/precheck", pic, {
              version: 1,
              mode: "MANUAL",
              reason: "Semakan sendiri latihan",
            });
            expect(manual.statusCode, manual.body).toBe(200);
            const precheckHistory = await app.inject({
              url: review + "/precheck",
              headers: ppsk,
            });
            expect(precheckHistory.statusCode, precheckHistory.body).toBe(200);
            expect(precheckHistory.json().history).toHaveLength(2);
            expect(
              (
                await post(review + "/precheck", ppsk, {
                  version: 1,
                  mode: "AUTO",
                })
              ).statusCode,
            ).toBe(403);
            expect(
              (
                await post(review, pic, {
                  action: "CONFIRM_COMPLETE",
                  version: 1,
                  reason: "Bukti latihan lengkap",
                })
              ).statusCode,
            ).toBe(200);
            if (capacity === "INDIVIDUAL") {
              // Pause after both writes. A DB-clock expiry must undo the
              // registration event and applicant notice before a fresh retry.
              const effects = async () => {
                if (ownerPool) return ownerPool.use(async (c) =>
                  (await queryRows<{ A: number; N: number }>(c,
                    `SELECT (SELECT COUNT(*) FROM STL_AUDIT_LOGS WHERE TARGET=:id
                        AND ACTION='SYNTHETIC_PORTAL_REGISTERED') A,
                      (SELECT COUNT(*) FROM STL_NOTIFICATIONS WHERE USER_ID=:actor
                        AND TYPE='SYNTHETIC_REVIEW') N FROM DUAL`,
                    { id, actor: owner.userId }))[0]);
                return {
                  A: await db.auditLog.count({where:{target:id, action:"SYNTHETIC_PORTAL_REGISTERED"}}),
                  N: await db.notification.count({where:{userId:owner.userId,type:"SYNTHETIC_REVIEW"}}),
                };
              };
              const before = await effects();
              expect(before.A).toBe(0);
              if (ownerPool) {
                await ownerPool.use((c) => c.execute(
                  `CREATE TRIGGER STL_TEST_PPSK_FINAL AFTER INSERT ON STL_NOTIFICATIONS
                   FOR EACH ROW WHEN (NEW.TYPE='SYNTHETIC_REVIEW')
                   BEGIN DBMS_SESSION.SLEEP(3); END;`));
              } else {
                await db.$executeRaw`CREATE FUNCTION stl_test_ppsk_final() RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN PERFORM pg_sleep(3); RETURN NEW; END $$`;
                await db.$executeRaw`CREATE TRIGGER stl_test_ppsk_final AFTER INSERT ON notifications
                  FOR EACH ROW WHEN (NEW.type='SYNTHETIC_REVIEW') EXECUTE FUNCTION stl_test_ppsk_final()`;
              }
              try {
                if (ownerPool) {
                  await ownerPool.transaction((c) => c.execute(
                    `UPDATE STL_USER_ROLE_ASSIGNMENTS SET ENDS_AT=SYSTIMESTAMP+INTERVAL '2' SECOND
                     WHERE USER_ID=:actor AND ROLE_ID='PPSK'`, { actor: ppsk.userId }));
                } else {
                  await db.$executeRaw`UPDATE user_role_assignments SET "endsAt"=(clock_timestamp()+interval '2 seconds') AT TIME ZONE 'UTC'
                    WHERE "userId"=${ppsk.userId} AND "roleId"='PPSK'`;
                }
                const start = Date.now();
                const denied = await post(review, ppsk, {
                  action: "REGISTER", version: 2, reason: "Ujian luput pelantikan PPSK",
                });
                expect(denied.statusCode, denied.body).toBe(403);
                expect(Date.now() - start).toBeGreaterThanOrEqual(2900);
                expect(await effects()).toEqual(before);
              } finally {
                if (ownerPool) {
                  await ownerPool.use((c) => c.execute("DROP TRIGGER STL_TEST_PPSK_FINAL"));
                  await ownerPool.transaction((c) => c.execute(
                    "UPDATE STL_USER_ROLE_ASSIGNMENTS SET ENDS_AT=NULL WHERE USER_ID=:actor AND ROLE_ID='PPSK'",
                    { actor: ppsk.userId }));
                } else {
                  await db.$executeRaw`DROP TRIGGER stl_test_ppsk_final ON notifications`;
                  await db.$executeRaw`DROP FUNCTION stl_test_ppsk_final()`;
                  await db.userRoleAssignment.updateMany({where:{userId:ppsk.userId,roleId:"PPSK"},data:{endsAt:null}});
                }
              }
            }
            expect(
              (
                await post(review, ppsk, {
                  action: "REGISTER",
                  version: 2,
                  reason: "Pendaftaran latihan",
                })
              ).statusCode,
            ).toBe(200);
            expect((await command(pic, 0, "REFER")).statusCode).toBe(409);
            // Legacy data already has invoice/receipt audit events, before the
            // append-only financial table was introduced.
            const legacyWrites =
              capacity === "COMPANY"
                ? vi
                    .spyOn(financialJournal, "recordSyntheticFinancialEntry")
                    .mockResolvedValue(undefined)
                : undefined;
            try {
              expect(
                (await post(review + "/billing", ppsk, { action: "ISSUE" }))
                  .statusCode,
              ).toBe(200);
              expect(
                (
                  await post(review + "/billing", financeOfficer, {
                    action: "SIMULATE_SETTLEMENT",
                  })
                ).statusCode,
              ).toBe(200);
            } finally {
              legacyWrites?.mockRestore();
            }
            expect((await command(pic, 0, "REFER")).statusCode).toBe(409);
            if (
              kitDirectory &&
              process.env.STAYLINK_COMPLETION_PARITY_UI_FLOW === "true"
            ) {
              const beforeBkt = await command(pic, 0, "REFER");
              expect(beforeBkt.statusCode).toBe(409);
              expect(beforeBkt.json().message).toBe("Rekod penerimaan BKT latihan dahulu.");
              await writeKit(draft, id);
              return;
            }
            const readyBkt = await app.inject({
              url: root + "/completion/queue",
              headers: council,
            });
            expect(readyBkt.statusCode, readyBkt.body).toBe(200);
            expect(readyBkt.json().cases).toEqual(
              expect.arrayContaining([expect.objectContaining({ id })]),
            );
            if (capacity === "INDIVIDUAL") {
              if (ownerPool) {
                await ownerPool.use((c) =>
                  c.execute(`CREATE OR REPLACE TRIGGER STL_TEST_BKT_FINAL
                  AFTER INSERT ON STL_AUDIT_LOGS FOR EACH ROW
                  WHEN (NEW.ACTION = 'SYNTHETIC_PORTAL_COMPLETION')
                  BEGIN
                    IF JSON_VALUE(:NEW.METADATA, '$.command.action') = 'RECEIVE_BKT' THEN
                      DBMS_SESSION.SLEEP(3);
                    END IF;
                  END;`),
                );
                await ownerPool.transaction((c) =>
                  c.execute(
                    `UPDATE STL_USER_ROLE_ASSIGNMENTS
                  SET ENDS_AT=SYSTIMESTAMP+INTERVAL '2' SECOND WHERE USER_ID=:id AND ROLE_ID='URUS_SETIA_JK'`,
                    { id: council.userId },
                  ),
                );
              } else {
                await db.$executeRaw`CREATE FUNCTION stl_test_bkt_final() RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN IF NEW.action='SYNTHETIC_PORTAL_COMPLETION'
                    AND NEW.metadata->'command'->>'action'='RECEIVE_BKT'
                    THEN PERFORM pg_sleep(3); END IF; RETURN NEW; END $$`;
                await db.$executeRaw`CREATE TRIGGER stl_test_bkt_final AFTER INSERT ON audit_logs
                  FOR EACH ROW EXECUTE FUNCTION stl_test_bkt_final()`;
                await db.$executeRaw`UPDATE user_role_assignments SET "endsAt"=(clock_timestamp()+interval '2 seconds') AT TIME ZONE 'UTC'
                  WHERE "userId"=${council.userId} AND "roleId"='URUS_SETIA_JK'`;
              }
              try {
                const expired = await command(council, 0, "RECEIVE_BKT", {
                  note: "Ujian luput kelayakan pegawai",
                });
                expect(expired.statusCode, expired.body).toBe(403);
              } finally {
                if (ownerPool) {
                  await ownerPool.use((c) =>
                    c.execute("DROP TRIGGER STL_TEST_BKT_FINAL"),
                  );
                  await ownerPool.transaction((c) =>
                    c.execute(
                      `UPDATE STL_USER_ROLE_ASSIGNMENTS
                    SET ENDS_AT=NULL WHERE USER_ID=:id AND ROLE_ID='URUS_SETIA_JK'`,
                      { id: council.userId },
                    ),
                  );
                } else {
                  await db.$executeRaw`DROP TRIGGER stl_test_bkt_final ON audit_logs`;
                  await db.$executeRaw`DROP FUNCTION stl_test_bkt_final()`;
                  await db.userRoleAssignment.updateMany({
                    where: { userId: council.userId, roleId: "URUS_SETIA_JK" },
                    data: { endsAt: null },
                  });
                }
              }
            }
            const bkt = await command(council, 0, "RECEIVE_BKT", {
              note: "Penerimaan BKT sintetik",
            });
            expect(bkt.statusCode, bkt.body).toBe(200);
            offset++;
            expect((await command(spt, 0, "REFER")).statusCode).toBe(404);
            const configuredAssignments =
              process.env.STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS!;
            const assignments = JSON.parse(configuredAssignments);
            // Missing recipient causes a real FK failure after the journal append and the first insert.
            assignments.KEJURUTERAAN = randomUUID();
            vi.stubEnv(
              "STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS",
              JSON.stringify(assignments),
            );
            const faulty = oracleRepositories
              ? await buildOracleLabApp(oracleRepositories)
              : await buildApp();
            try {
              const rejected = await faulty.inject({
                method: "POST",
                url: completion,
                headers: pic,
                payload: { version: offset, command: { action: "REFER" } },
              });
              expect(rejected.statusCode, rejected.body).toBe(500);
            } finally {
              await faulty.close();
              vi.stubEnv(
                "STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS",
                configuredAssignments,
              );
            }
            const afterRollback = await app.inject({
              url: completion,
              headers: pic,
            });
            expect(afterRollback.json()).toMatchObject({
              version: offset,
              referral: null,
            });
            const recipient = await app.inject({
              url: "/api/dashboard",
              headers: planning,
            });
            expect(recipient.json().notifications).toEqual([]);
            expect((await command(pic, 0, "REFER")).statusCode).toBe(200);
            for (const department of [planning, engineering]) {
              const dashboard = await app.inject({
                url: "/api/dashboard",
                headers: department,
              });
              expect(dashboard.json().notifications).toMatchObject([
                { title: "Rujukan teknikal LATIHAN STAYLink" },
              ]);
            }

            const queue = await app.inject({
              url: root + "/completion/queue",
              headers: planning,
            });
            expect(queue.statusCode, queue.body).toBe(200);
            const { scopes } = queue
              .json()
              .cases.find((row: { id: string }) => row.id === id);
            expect(scopes).toHaveLength(4);
            expect(
              new Set(scopes.map((scope: { unitId: string }) => scope.unitId))
                .size,
            ).toBe(1);
            expect(
              (
                await command(pic, 1, "SUBMIT_PAPER", {
                  summary: "Ulasan belum lengkap",
                })
              ).statusCode,
            ).toBe(409);
            expect(
              (
                await command(planning, 0, "COMMENT", {
                  general: "Semakan perancang latihan",
                  details: [],
                })
              ).statusCode,
            ).toBe(409);
            const invalidScope = {
              unitId: scopes[0].unitId,
              floorId: "a78c8455-e65f-4c0b-afff-21f25d270bf1",
              comment: "Di luar skop",
            };
            expect(
              (
                await command(planning, 1, "COMMENT", {
                  general: "Semakan perancang latihan",
                  details: [invalidScope],
                })
              ).statusCode,
            ).toBe(409);
            const slaDeadline = queue
              .json()
              .cases.find((item: { id: string }) => item.id === id)
              .referral.deadline;
            if (
              capacity === "INDIVIDUAL" &&
              (!oracle || process.env.ORACLE_CONSOL_WORKER_ENV)
            ) {
              const key = `TECH_PRE_DUE:${id}:2:PERANCANG_BANDAR`;
              if (ownerPool)
                await ownerPool.transaction((c) =>
                  c.execute(
                    "UPDATE STL_TRAINING_REMINDER_OUTBOX SET AVAILABLE_AT=SYSTIMESTAMP-INTERVAL '1' MINUTE WHERE DEDUPE_KEY=:key",
                    { key },
                  ),
                );
              else
                await db.trainingReminderOutbox.update({
                  where: { dedupeKey: key },
                  data: { availableAt: new Date(0) },
                });
              const mails: string[] = [];
              const sender = async (email: {
                to: string;
                messageId: string;
              }) => {
                if (
                  email.to ===
                  planning.cookie.slice("staylink=".length) + "@example.test"
                )
                  mails.push(email.messageId);
              };
              if (ownerPool) {
                const env = parse(
                  await readFile(process.env.ORACLE_CONSOL_WORKER_ENV!),
                );
                const workerPool = await createOraclePool(
                  oracleConfig(env, "runtime"),
                );
                try {
                  const worker = createOracleTrainingReminders(workerPool);
                  await Promise.all([
                    worker.deliver(sender),
                    worker.deliver(sender),
                  ]);
                } finally {
                  await workerPool.close();
                }
              } else
                await Promise.all([
                  deliverTrainingReminders(sender),
                  deliverTrainingReminders(sender),
                ]);
              expect(mails).toHaveLength(1);
              const inbox = await app.inject({
                url: "/api/dashboard",
                headers: planning,
              });
              expect(inbox.json().notifications).toEqual(
                expect.arrayContaining([
                  expect.objectContaining({
                    type: "TRAINING_TECHNICAL_REMINDER",
                  }),
                ]),
              );
            }
            const now = Date.now();
            expect(slaDeadline - now).toBeGreaterThan(7 * 86_400_000 - 10_000);
            expect(new Date(slaDeadline + 8 * 3600_000).toISOString().slice(11)).toBe("23:59:59.999Z");
            expect(slaDeadline - now).toBeLessThan(8 * 86_400_000);
            const clock = vi.spyOn(Date, "now").mockReturnValue(slaDeadline + 1);
            try {
              const overdue = await app.inject({ remoteAddress: "192.0.2.250",
                url: root + "/completion/queue",
                headers: ppsk,
              });
              expect(overdue.statusCode, overdue.body).toBe(200);
              expect(overdue.json().summary.overdue).toBeGreaterThanOrEqual(1);
              const details = await app.inject({ remoteAddress: "192.0.2.250",
                url: completion,
                headers: pic,
              });
              expect(details.json().consolidation).toMatchObject({
                deadline: slaDeadline,
                departments: [{ status: "OVERDUE" }, { status: "OVERDUE" }],
              });
            } finally {
              clock.mockRestore();
            }
            for (const department of [planning, engineering]) {
              const ack = await command(department, 1, "ACK_REFERRAL");
              expect(ack.statusCode, ack.body).toBe(200);
              offset++;
            }
            const comments = [
              {
                general: "Semakan perancang",
                details: [
                  {
                    unitId: scopes[0].unitId,
                    floorId: scopes[0].floorId,
                    comment: "Ulasan unit dan tingkat",
                  },
                ],
              },
              { general: "Semakan kejuruteraan", details: [] },
            ];
            const actors = [planning, engineering];
            const simultaneous = await Promise.all(
              actors.map((actor, i) =>
                command(actor, 1, "COMMENT", comments[i]),
              ),
            );
            expect(
              simultaneous.map(({ statusCode }) => statusCode).sort(),
            ).toEqual([200, 409]);
            const retry = simultaneous.findIndex(
              ({ statusCode }) => statusCode === 409,
            );
            expect(
              (await command(actors[retry], 2, "COMMENT", comments[retry]))
                .statusCode,
            ).toBe(200);
            const reconciliation =
              completion + "/financial-ledger/reconciliation";
            const consolidation = async () => {
              const response = await app.inject({
                url: completion,
                headers: pic,
              });
              expect(response.statusCode, response.body).toBe(200);
              return response.json().consolidation;
            };
            expect(await consolidation()).toMatchObject({
              submittedPaperVersion: null,
              departments: [
                {
                  department: "PERANCANG_BANDAR",
                  status: "RECEIVED",
                  current: comments[0],
                },
                {
                  department: "KEJURUTERAAN",
                  status: "RECEIVED",
                  current: comments[1],
                },
              ],
            });
            async function overdueAt(time: number) {
              const clock = vi.spyOn(Date, "now").mockReturnValue(time);
              try {
                const [detail, dashboard, report, csv] = await Promise.all([
                  app.inject({ remoteAddress: "192.0.2.250", url: completion, headers: pic }),
                  app.inject({ remoteAddress: "192.0.2.250",
                    url: root + "/completion/queue?view=overdue",
                    headers: ppsk,
                  }),
                  app.inject({ remoteAddress: "192.0.2.250",
                    url: root + "/reports/applications",
                    headers: ppsk,
                  }),
                  app.inject({ remoteAddress: "192.0.2.250",
                    url: root + "/reports/applications?format=csv",
                    headers: ppsk,
                  }),
                ]);
                for (const response of [detail, dashboard, report, csv])
                  expect(response.statusCode, response.body).toBe(200);
                const registered = report
                  .json()
                  .rows.find(
                    (row: { status: string }) => row.status === "REGISTERED",
                  );
                const csvRegistered = csv.body
                  .split("\r\n")
                  .find((line) => line.startsWith("SPU,REGISTERED,"));
                expect(Number(csvRegistered?.split(",")[6])).toBe(
                  registered.overdue,
                );
                return {
                  detail: detail.json().overdue,
                  dashboard: dashboard.json().summary.overdue,
                  report: registered.overdue,
                };
              } finally {
                clock.mockRestore();
              }
            }
            const bothSubmitted = await overdueAt(slaDeadline + 1);
            expect(bothSubmitted.detail).toBe(false);
            const returnedComment = await command(pic, 3, "RETURN_COMMENT", {
              department: "PERANCANG_BANDAR",
              reason: "Perlu maklumat tambahan latihan",
            });
            expect(returnedComment.statusCode, returnedComment.body).toBe(200);
            offset++;
            expect((await overdueAt(slaDeadline)).detail).toBe(false);
            for (const now of [slaDeadline + 1, slaDeadline + 2]) {
              expect(await overdueAt(now)).toEqual({
                detail: true,
                dashboard: bothSubmitted.dashboard + 1,
                report: bothSubmitted.report + 1,
              });
            }
            const resentComment = await command(
              planning,
              3,
              "COMMENT",
              comments[0],
            );
            expect(resentComment.statusCode, resentComment.body).toBe(200);
            offset++;
            expect(
              (
                await command(pic, 3, "SUBMIT_PAPER", {
                  summary: "Kertas Pertimbangan latihan",
                })
              ).statusCode,
            ).toBe(200);
            const returnPaper = await command(council, 4, "RETURN_PAPER", {
              reason: "Pinda syor latihan",
            });
            expect(returnPaper.statusCode, returnPaper.body).toBe(200);
            offset++;
            expect(await consolidation()).toMatchObject({
              submittedPaperVersion: null,
              departments: [
                {
                  previous: { comment: comments[0] },
                  returnReason: "Perlu maklumat tambahan latihan",
                },
                { current: comments[1] },
              ],
            });
            const resendPaper = await command(pic, 4, "SUBMIT_PAPER", {
              summary: "Kertas Pertimbangan semakan latihan",
            });
            expect(resendPaper.statusCode, resendPaper.body).toBe(200);
            expect((await consolidation()).submittedPaperVersion).toEqual(
              expect.any(Number),
            );
            offset++;
            const outcomes = scopes.map(
              (
                { unitId, floorId }: { unitId: string; floorId: string },
                i: number,
              ) => ({
                unitId,
                floorId,
                outcome: ["SK", "TANGGUH", "SKB", "TOLAK"][i],
                ...(i === 1 && { followUpBy: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0,10) }),
                ...(i === 2 && {
                  conditionUntil: new Date(Date.now() + 86_400_000)
                    .toISOString()
                    .slice(0, 10),
                }),
                reason: historicalDecision ? "WP02-H08 Keputusan mesyuarat latihan" : "Keputusan mesyuarat latihan",
              }),
            );
            expect(
              (await command(signer, 4, "DECIDE", { decisions: outcomes }))
                .statusCode,
            ).toBe(403);
            expect(
              (await command(council, 4, "DECIDE", { decisions: outcomes }))
                .statusCode,
            ).toBe(200);
            expect((await command(signer, 5, "SIGN")).statusCode).toBe(200);
            const skbDue = new Date(
              outcomes[2].conditionUntil + "T16:00:00.000Z",
            );
            const workflow = runtime
              ? createOracleCompletionRuntime(runtime)
              : postgresCompletion;
            const email =
              owner.cookie.slice("staylink=".length) + "@example.test";
            const draftVersion = submitted.json().version;
            for (const [instant, expected] of [
              [skbDue.getTime() - 1, null],
              [skbDue.getTime(), email],
              [skbDue.getTime() + 1, email],
            ] as const) {
              await workflow.transaction(async (tx) => {
                expect(
                  await eligibleCaseRecipient(
                    {
                      ...tx,
                      databaseNow: async () => new Date(instant),
                    },
                    {
                      kind: "CASE_SKB_EXPIRY",
                      draftId: draft,
                      draftVersion,
                      recipientId: owner.userId,
                      availableAt: skbDue,
                      context: {
                        submissionId: id,
                        date: outcomes[2].conditionUntil!,
                      },
                    },
                    async () => email,
                    true,
                  ),
                ).toBe(expected);
              });
            }

            const first = await app.inject({
              url: appUrl + "/completion/letters/1",
              headers: owner,
            });
            expect(first.statusCode).toBe(200);
            expect(first.headers["cache-control"]).toContain("no-store");
            expect(first.body).toMatch(/LATIHAN[\s\S]+TANGGUH/);
            expect(first.body).toContain("| SKB |");
            expect(first.body).toContain("| TOLAK |");
            expect(
              (
                await app.inject({
                  url: appUrl + "/completion/letters/1",
                  headers: other,
                })
              ).statusCode,
            ).toBe(404);
            // This fixture mode ends at a signed, downloadable decision.
            // The regular parity suite continues through financial and archive regressions.
            if (historicalDecision) return;
            expect((await command(recordsOfficer, 6, "CLOSE")).statusCode).toBe(409);
            expect(
              (
                await post(appUrl + "/completion", owner, {
                  version: 6 + offset,
                  command: {
                    action: "RESPOND",
                    note: "Bukti pindaan latihan tersedia",
                  },
                })
              ).statusCode,
            ).toBe(200);
            expect((await command(pic, 7, "CHECK_RESPONSE")).statusCode).toBe(
              200,
            );
            expect(
              (await command(ppsk, 8, "ALLOW_RECONSIDERATION")).statusCode,
            ).toBe(200);
            expect(
              (
                await command(pic, 9, "REREFER", {
                  departments: ["KEJURUTERAAN"],
                })
              ).statusCode,
            ).toBe(200);
            expect(
              (
                await command(planning, 10, "COMMENT", {
                  general: "Tidak dirujuk semula",
                  details: [],
                })
              ).statusCode,
            ).toBe(409);
            const followupAck = await command(engineering, 10, "ACK_REFERRAL");
            expect(followupAck.statusCode, followupAck.body).toBe(200);
            offset++;
            expect(
              (
                await command(engineering, 10, "COMMENT", {
                  general: "Semakan susulan selesai",
                  details: [],
                })
              ).statusCode,
            ).toBe(200);
            expect(
              (
                await command(pic, 11, "SUBMIT_PAPER", {
                  summary: "Kertas susulan latihan",
                })
              ).statusCode,
            ).toBe(200);
            expect(
              (
                await command(council, 12, "DECIDE", {
                  decisions: outcomes
                    .slice(1, 3)
                    .map(
                      ({
                        unitId,
                        floorId,
                        reason,
                      }: {
                        unitId: string;
                        floorId: string;
                        reason: string;
                      }) => ({ unitId, floorId, reason, outcome: "SK" }),
                    ),
                })
              ).statusCode,
            ).toBe(200);
            expect((await command(signer, 13, "SIGN")).statusCode).toBe(200);
            expect(
              (
                await app.inject({
                  url: appUrl + "/completion/letters/1",
                  headers: owner,
                })
              ).body,
            ).toBe(first.body);
            expect(
              (
                await app.inject({
                  url: appUrl + "/completion/letters/2",
                  headers: owner,
                })
              ).body,
            ).toContain("Surat susulan");
            const invoice = await command(ppsk, 14, "ISSUE_SECOND").then(
              (r) => r.json().invoice,
            );
            expect(invoice.amountSen).toBe(1234);
            expect((await command(recordsOfficer, 15, "CLOSE")).statusCode).toBe(409);
            const callback = (
              amountSen: number,
              key = process.env.STAYLINK_SYNTHETIC_CALLBACK_KEY!,
            ) => {
              const payload = JSON.stringify({
                invoiceId: invoice.id,
                eventId: invoice.id,
                providerReference: "SYNTHETIC-" + invoice.id,
                currency: "MYR",
                amountSen,
                outcome: "SETTLED",
              });
              return app.inject({
                method: "POST",
                url: root + "/callbacks/payment-second/" + id,
                headers: {
                  "x-staylink-synthetic-signature": createHmac(
                    "sha256",
                    Buffer.from(key, "hex"),
                  )
                    .update(payload)
                    .digest("hex"),
                },
                payload: { payload },
              });
            };
            expect((await callback(1234, "aa".repeat(32))).statusCode).toBe(
              401,
            );
            expect((await callback(1235)).statusCode).toBe(409);
            const callbacks = await Promise.all([
              callback(1234),
              callback(1234),
            ]);
            expect(callbacks.map((r) => r.json().result).sort()).toEqual([
              "REPLAY",
              "SETTLED",
            ]);
            const adjustmentUrl = appUrl + "/financial-adjustments";
            const adjustmentReview = review + "/financial-adjustments";
            const adjustmentRequest = {
              requestId: randomUUID(),
              stage: 2,
              kind: "REFUND",
              amountSen: 234,
              reason: "Semakan resit sintetik",
            };
            const adjustment = (
              url: string,
              headers: typeof owner,
              payload?: Record<string, unknown>,
            ) =>
              app.inject({
                method: payload ? "POST" : "GET",
                url,
                headers,
                payload,
              });
            expect((await adjustment(adjustmentUrl, other)).statusCode).toBe(
              404,
            );
            expect((await adjustment(adjustmentReview, spt)).statusCode).toBe(
              404,
            );
            const secondBalance = (response: {
              json(): { balances: { stage: number }[] };
            }) => response.json().balances.find(({ stage }) => stage === 2);
            const initialAdjustment = await adjustment(adjustmentUrl, owner);
            expect(initialAdjustment.statusCode, initialAdjustment.body).toBe(
              200,
            );
            expect(secondBalance(initialAdjustment)).toMatchObject({
              stage: 2,
              amountSen: 1234,
              availableSen: 1234,
            });
            const requests = await Promise.all([
              adjustment(adjustmentUrl, owner, adjustmentRequest),
              adjustment(adjustmentUrl, owner, adjustmentRequest),
            ]);
            for (const response of requests) {
              expect(response.statusCode, response.body).toBe(200);
              expect(response.json().requests).toHaveLength(1);
            }
            expect(
              (
                await adjustment(adjustmentUrl, owner, {
                  ...adjustmentRequest,
                  amountSen: 235,
                })
              ).statusCode,
            ).toBe(409);
            expect(
              (
                await adjustment(adjustmentUrl, owner, {
                  ...adjustmentRequest,
                  requestId: randomUUID(),
                  kind: "DISPUTE",
                })
              ).statusCode,
            ).toBe(409);
            const adjustmentDecision = {
              requestId: adjustmentRequest.requestId,
              reason: "Bukti latihan disahkan",
            };
            expect(
              (
                await adjustment(adjustmentReview, pic, {
                  ...adjustmentDecision,
                  action: "APPROVE",
                })
              ).statusCode,
            ).toBe(403);
            expect(
              (
                await adjustment(adjustmentReview, ppsk, {
                  ...adjustmentDecision,
                  action: "APPROVE",
                })
              ).statusCode,
            ).toBe(409);
            const reviewedAdjustment = await adjustment(adjustmentReview, financeOfficer, {
              ...adjustmentDecision,
              action: "REVIEW",
            });
            expect(reviewedAdjustment.statusCode, reviewedAdjustment.body).toBe(
              200,
            );
            const approvedAdjustment = await adjustment(
              adjustmentReview,
              ppsk,
              { ...adjustmentDecision, action: "APPROVE" },
            );
            expect(approvedAdjustment.statusCode, approvedAdjustment.body).toBe(
              200,
            );
            expect(secondBalance(approvedAdjustment)).toMatchObject({
              amountSen: 1234,
              reservedSen: 0,
              reversedSen: 234,
              netSettledSen: 1000,
              availableSen: 1000,
            });
            expect(
              approvedAdjustment
                .json()
                .requests[0].history.map(
                  ({ event }: { event: string }) => event,
                ),
            ).toEqual(["REQUESTED", "REVIEWED", "REVERSAL"]);
            const refundReplay = await adjustment(adjustmentReview, ppsk, {
              ...adjustmentDecision,
              action: "APPROVE",
            });
            expect(refundReplay.statusCode, refundReplay.body).toBe(200);
            expect(refundReplay.json()).toEqual(approvedAdjustment.json());
            expect(
              (await adjustment(adjustmentReview + "?format=csv", pic))
                .statusCode,
            ).toBe(403);
            const statementCsv = await adjustment(
              adjustmentReview + "?format=csv",
              ppsk,
            );
            expect(statementCsv.statusCode, statementCsv.body).toBe(200);
            expect(statementCsv.body).toContain(
              `2,${invoice.id},1234,234,1000,0,1000`,
            );
            expect(statementCsv.body).not.toContain(adjustmentDecision.reason);
            const dispute = {
              ...adjustmentRequest,
              requestId: randomUUID(),
              kind: "DISPUTE",
              amountSen: 100,
            };
            const openedDispute = await adjustment(
              adjustmentUrl,
              owner,
              dispute,
            );
            expect(openedDispute.statusCode, openedDispute.body).toBe(200);
            expect(secondBalance(openedDispute)).toMatchObject({
              reservedSen: 100,
              availableSen: 900,
            });
            const disputeDecision = {
              requestId: dispute.requestId,
              reason: adjustmentDecision.reason,
            };
            const reviewedDispute = await adjustment(adjustmentReview, financeOfficer, {
              ...disputeDecision,
              action: "REVIEW",
            });
            expect(reviewedDispute.statusCode, reviewedDispute.body).toBe(200);
            const rejectedDispute = await adjustment(adjustmentReview, ppsk, {
              ...disputeDecision,
              action: "REJECT",
            });
            expect(rejectedDispute.statusCode, rejectedDispute.body).toBe(200);
            expect(secondBalance(rejectedDispute)).toMatchObject({
              reservedSen: 0,
              reversedSen: 234,
              availableSen: 1000,
            });
            const failedAdjustment = {
              ...dispute,
              requestId: randomUUID(),
              amountSen: 50,
            };
            if (ownerPool) {
              await ownerPool.use((connection) =>
                connection.execute(
                  `CREATE TRIGGER STL_TEST_ADJUSTMENT_AUDIT BEFORE INSERT ON STL_AUDIT_LOGS FOR EACH ROW
                 BEGIN
                   IF :NEW.ACTION='SYNTHETIC_FINANCIAL_ADJUSTMENT' THEN
                     RAISE_APPLICATION_ERROR(-20071,'Synthetic audit write failure');
                   END IF;
                 END;`,
                ),
              );
            } else {
              await db.$executeRaw`CREATE FUNCTION stl_test_adjustment_audit() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                  IF NEW.action='SYNTHETIC_FINANCIAL_ADJUSTMENT' THEN
                    RAISE EXCEPTION 'Synthetic audit write failure';
                  END IF;
                  RETURN NEW;
                END; $$`;
              await db.$executeRaw`CREATE TRIGGER stl_test_adjustment_audit BEFORE INSERT ON audit_logs
                FOR EACH ROW EXECUTE FUNCTION stl_test_adjustment_audit()`;
            }
            try {
              const failedWrite = await adjustment(
                adjustmentUrl,
                owner,
                failedAdjustment,
              );
              expect(failedWrite.statusCode, failedWrite.body).toBe(500);
            } finally {
              if (ownerPool) {
                await ownerPool.use((connection) =>
                  connection.execute("DROP TRIGGER STL_TEST_ADJUSTMENT_AUDIT"),
                );
              } else {
                await db.$executeRaw`DROP TRIGGER stl_test_adjustment_audit ON audit_logs`;
                await db.$executeRaw`DROP FUNCTION stl_test_adjustment_audit()`;
              }
            }
            const afterFailure = await adjustment(adjustmentUrl, owner);
            expect(afterFailure.statusCode, afterFailure.body).toBe(200);
            expect(afterFailure.json()).toEqual(rejectedDispute.json());

            const newAdjustment = {
              ...dispute,
              requestId: randomUUID(),
              kind: "ADJUSTMENT",
              amountSen: 50,
            };
            const openedAdjustment = await adjustment(
              adjustmentUrl,
              owner,
              newAdjustment,
            );
            expect(openedAdjustment.statusCode, openedAdjustment.body).toBe(
              200,
            );
            expect(secondBalance(openedAdjustment)).toMatchObject({
              reservedSen: 50,
              availableSen: 950,
            });

            expect((await command(recordsOfficer, 16, "CLOSE")).statusCode).toBe(409);
            for (const [officer, action] of [[financeOfficer, "REVIEW"], [ppsk, "REJECT"]] as const) {
              const decision = await adjustment(adjustmentReview, officer, {
                requestId: newAdjustment.requestId, action, reason: "Semakan pelarasan sebelum tutup",
              });
              expect(decision.statusCode, decision.body).toBe(200);
            }
            const closedCase = await command(recordsOfficer, 16, "CLOSE");
            expect(closedCase.statusCode, closedCase.body).toBe(200);
            expect(
              (
                await app.inject({
                  url: appUrl + "/completion",
                  headers: owner,
                })
              ).json().closed,
            ).toBe(true);
            await writeKit(draft, id);
            const letter = await app.inject({
              url: appUrl + "/completion/letters/1?format=pdf",
              headers: owner,
            });
            expect(letter.statusCode, letter.body.slice(0, 100)).toBe(200);
            expect(letter.headers["x-staylink-letter-template"]).toBe(
              "SYNTHETIC-DECISION-LETTER-v2",
            );
            expect(letter.headers["content-digest"]).toMatch(/^sha-256=:/);
            const reconcile = (headers = ppsk) =>
              app.inject({ url: reconciliation, headers });
            const dryRun = await reconcile();
            expect(dryRun.statusCode, dryRun.body).toBe(200);
            const missing =
              capacity === "COMPANY"
                ? [
                    { stage: 1, event: "INVOICE" },
                    { stage: 1, event: "RECEIPT" },
                  ]
                : [];
            expect(dryRun.json()).toMatchObject({
              missing,
              conflicts: [],
              added: 0,
              source: { outstandingSen: 0 },
              ledger: { outstandingSen: 0 },
            });
            expect((await reconcile(pic)).statusCode).toBe(404);
            expect((await reconcile(spt)).statusCode).toBe(404);
            expect(
              (await post(reconciliation, ppsk, { confirm: true })).statusCode,
            ).toBe(404);
            vi.stubEnv("STAYLINK_SYNTHETIC_LEDGER_BACKFILL", "true");
            expect(
              (await post(reconciliation, ppsk, { confirm: false })).statusCode,
            ).toBe(400);
            if (capacity === "COMPANY") {
              // Force the audit write to fail after the ledger inserts. A retry
              // must still see the original dry-run result on both engines.
              if (ownerPool) {
                await ownerPool.use((c) =>
                  c.execute(`CREATE OR REPLACE TRIGGER STL_TEST_BACKFILL_AUDIT
                  BEFORE INSERT ON STL_AUDIT_LOGS FOR EACH ROW
                  WHEN (NEW.ACTION = 'SYNTHETIC_LEDGER_BACKFILLED')
                  BEGIN RAISE_APPLICATION_ERROR(-20981, 'synthetic audit failure'); END;`),
                );
              } else {
                await db.$executeRaw`CREATE FUNCTION stl_test_backfill_audit() RETURNS trigger LANGUAGE plpgsql AS $$
                  BEGIN IF NEW.action = 'SYNTHETIC_LEDGER_BACKFILLED' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`;
                await db.$executeRaw`CREATE TRIGGER stl_test_backfill_audit BEFORE INSERT ON audit_logs
                  FOR EACH ROW EXECUTE FUNCTION stl_test_backfill_audit()`;
              }
              try {
                expect(
                  (await post(reconciliation, ppsk, { confirm: true }))
                    .statusCode,
                ).toBe(500);
                expect((await reconcile()).json()).toEqual(dryRun.json());
              } finally {
                if (ownerPool)
                  await ownerPool.use((c) =>
                    c.execute("DROP TRIGGER STL_TEST_BACKFILL_AUDIT"),
                  );
                else {
                  await db.$executeRaw`DROP TRIGGER stl_test_backfill_audit ON audit_logs`;
                  await db.$executeRaw`DROP FUNCTION stl_test_backfill_audit()`;
                }
              }
            }
            const apply = () => post(reconciliation, ppsk, { confirm: true });
            const [firstBackfill, concurrentBackfill] = await Promise.all([
              apply(),
              apply(),
            ]);
            expect(firstBackfill.statusCode, firstBackfill.body).toBe(200);
            expect(concurrentBackfill.statusCode, concurrentBackfill.body).toBe(
              200,
            );
            expect(
              [
                firstBackfill.json().added,
                concurrentBackfill.json().added,
              ].sort(),
            ).toEqual([0, missing.length]);
            const reconciled = (await reconcile()).json();
            expect(reconciled).toMatchObject({
              added: 0,
              missing: [],
              conflicts: [],
            });
            expect(reconciled.ledger).toEqual(reconciled.source);
            const backfills = ownerPool
              ? await ownerPool
                  .use((c) =>
                    queryRows<{ count: number }>(
                      c,
                      `SELECT COUNT(*) AS "count" FROM STL_AUDIT_LOGS
                  WHERE TARGET=:id AND ACTION='SYNTHETIC_LEDGER_BACKFILLED'`,
                      { id },
                    ),
                  )
                  .then(([row]) => row.count)
              : await db.auditLog.count({
                  where: { target: id, action: "SYNTHETIC_LEDGER_BACKFILLED" },
                });
            expect(backfills).toBe(capacity === "COMPANY" ? 1 : 0);
            if (capacity === "COMPANY") {
              // Reconciliation's uniqueness probe reads both the real current journal
              // and references under other submissions using the engine adapter.
              const provider = runtime
                ? createOracleCompletionRuntime(runtime)
                : postgresCompletion;
              await provider.transaction(async (tx) => {
                const action = "SYNTHETIC_PORTAL_INVOICE_ISSUED";
                const [source] = await tx.ledgerEvents(id, [action]);
                const invoice = mockInvoiceSchema.parse(source.metadata);
                const candidate = randomUUID();
                const crossCase = {
                  ...tx,
                  history: async function* () {},
                  ledgerEvents: async () => [
                    {
                      ...source,
                      metadata: { ...invoice, submissionId: candidate },
                    },
                  ],
                };
                const dry = await reconcileSyntheticLedger(
                  crossCase,
                  candidate,
                  draft,
                  invoice.unitIds,
                  [],
                  false,
                );
                expect(dry).toMatchObject({
                  added: 0,
                  conflicts: [
                    {
                      stage: 1,
                      event: "INVOICE",
                      reason: "REFERENCE_CONFLICT",
                    },
                  ],
                });
                await expect(
                  reconcileSyntheticLedger(
                    crossCase,
                    candidate,
                    draft,
                    invoice.unitIds,
                    [],
                    true,
                  ),
                ).rejects.toMatchObject({ statusCode: 409 });
                expect(await tx.financial.entries(candidate)).toEqual([]);
                const restored = await tx.financial.entries(id);
                expect(restored).toHaveLength(4);
                expect(restored[0]).toMatchObject({
                  stage: 1,
                  event: "INVOICE",
                  amountSen: invoice.amountSen,
                  createdAt: source.createdAt,
                });
              });
            }

            const ledger = await app.inject({
              url: completion + "/financial-ledger",
              headers: ppsk,
            });
            expect(ledger.statusCode, ledger.body).toBe(200);
            expect(
              ledger
                .json()
                .entries.map((entry: { stage: number; event: string }) => [
                  entry.stage,
                  entry.event,
                ]),
            ).toEqual([
              [1, "INVOICE"],
              [1, "RECEIPT"],
              [2, "INVOICE"],
              [2, "RECEIPT"],
            ]);
            if (ownerPool)
              await expect(
                ownerPool.transaction((c) =>
                  c.execute(
                    "UPDATE STL_SYNTH_FINANCIAL_ENTRIES SET AMOUNT_SEN=1 WHERE SUBMISSION_ID=:id",
                    { id },
                  ),
                ),
              ).rejects.toThrow(/ORA-20008/);
            else
              await expect(
                db.$executeRaw`UPDATE synthetic_financial_entries SET "amountSen"=1 WHERE "submissionId"=${id}`,
              ).rejects.toThrow();
            expect(
              (
                await app.inject({
                  url: completion + "/financial-ledger",
                  headers: pic,
                })
              ).statusCode,
            ).toBe(404);
            const retentionUrl = root + "/reports/archive?review=retention";
            const retention = () =>
              app.inject({ url: retentionUrl, headers: ppsk });
            expect((await retention()).json()).toMatchObject({
              retentionDays: 1,
            });
            expect(
              (await app.inject({ url: retentionUrl, headers: pic }))
                .statusCode,
            ).toBe(404);
            if (ownerPool) {
              await ownerPool.transaction((c) =>
                c.execute(
                  `UPDATE STL_AUDIT_LOGS
                SET CREATED_AT=SYSTIMESTAMP-INTERVAL '2' DAY
                WHERE TARGET=:id AND ACTION=:event AND JSON_VALUE(METADATA,'$.command.action')='CLOSE'`,
                  { id, event: completionEvent },
                ),
              );
            } else {
              await db.$executeRaw`UPDATE audit_logs SET "createdAt"=clock_timestamp()-interval '2 days'
                WHERE target=${id} AND action=${completionEvent} AND metadata->'command'->>'action'='CLOSE'`;
            }
            expect((await retention()).json().items).toEqual(
              expect.arrayContaining([
                expect.objectContaining({ id, eligibleAt: expect.any(String) }),
              ]),
            );
            for (const [version, action] of [
              "PLACE_HOLD",
              "RELEASE_HOLD",
              "REQUEST_REOPEN",
            ].entries()) {
              const record = await post(completion + "/records", action === "REQUEST_REOPEN" ? ppsk : recordsOfficer, {
                version,
                action,
                reason: "Ujian semakan rekod",
              });
              expect(record.statusCode, record.body).toBe(200);
              const candidates = await retention();
              expect(candidates.statusCode, candidates.body).toBe(200);
              expect(
                candidates
                  .json()
                  .items.some((row: { id: string }) => row.id === id),
              ).toBe(action === "RELEASE_HOLD");
            }
            const overlay = await app.inject({
              url: completion + "/records",
              headers: ppsk,
            });
            expect(overlay.statusCode, overlay.body).toBe(200);
            expect(overlay.json()).toMatchObject({
              version: 3,
              reopenRequested: true,
              reopenEnabled: true,
              disposalEnabled: false,
            });
            const report = await app.inject({
              url: root + "/reports/applications",
              headers: ppsk,
            });
            expect(report.statusCode, report.body).toBe(200);
            expect(
              report
                .json()
                .rows.find(
                  (item: { status: string }) => item.status === "REGISTERED",
                ).closed,
            ).toBeGreaterThanOrEqual(1);
            const csv = await app.inject({
              url: root + "/reports/applications?format=csv",
              headers: ppsk,
            });
            expect(csv.body).toContain("bayaran_pertama,bayaran_kedua");
            expect(
              (
                await app.inject({
                  url: root + "/reports/applications?district=SPT",
                  headers: ppsk,
                })
              ).statusCode,
            ).toBe(404);
            const archives = await app.inject({
              url: root + "/reports/archive",
              headers: ppsk,
            });
            expect(archives.statusCode, archives.body).toBe(200);
            expect(archives.json().items).toEqual(
              expect.arrayContaining([expect.objectContaining({ id })]),
            );
            const aggregate = await app.inject({
              url: root + "/completion/queue",
              headers: ppsk,
            });
            expect(aggregate.statusCode).toBe(200);
            expect(aggregate.json().cases).toEqual([]);
            expect(aggregate.json().summary.closed).toBeGreaterThanOrEqual(1);
            // The dashboard requests these resources in parallel using one
            // officer session. Oracle snapshot readers must not contend.
            const dashboardReads = await Promise.all(
              [
                root + "/completion/queue?view=closed",
                root + "/reviews",
                reconciliation,
                completion,
              ].map((url) => app.inject({ url, headers: ppsk })),
            );
            for (const response of dashboardReads)
              expect(response.statusCode, response.body).toBe(200);
            expect(
              (
                await app.inject({
                  url: root + "/completion/queue",
                  headers: spt,
                })
              ).statusCode,
            ).toBe(404);
            const existing = await app.inject({
              url: "/api/application-drafts/" + draft,
              headers: owner,
            });
            expect(existing.statusCode).toBe(200);
            expect(
              (
                await app.inject({
                  method: "PATCH",
                  url: "/api/application-drafts/" + draft,
                  headers: owner,
                  payload: {
                    version: existing.json().version,
                    capacity,
                    ...(companyId && { companyId }),
                    notes: "Percubaan selepas tutup",
                  },
                })
              ).statusCode,
            ).toBe(409);

            for (const [path, payload] of [
              [
                "/premises",
                { version: existing.json().version, premises: emptyPremises },
              ],
              [
                "/floors",
                {
                  version: existing.json().version,
                  floors: [
                    {
                      floorLabel: "X",
                      rooms: 1,
                      beds: 1,
                      workers: 1,
                      areaSqm: 2,
                      facilities: {
                        toilets: 1,
                        bathrooms: 1,
                        sinks: 1,
                        diningTables: 1,
                        diningChairs: 1,
                        fireExtinguishers: 1,
                      },
                    },
                  ],
                },
              ],
              ["/units", { version: existing.json().version, units: [] }],
            ] as const)
              expect((await put(path, payload)).statusCode).toBe(409);
            expect(
              (
                await post(appUrl + "/evidence", owner, {
                  version: existing.json().version,
                  verdict: "CLEAN",
                })
              ).statusCode,
            ).toBe(409);
            const events = ownerPool
              ? await ownerPool.use(
                  async (connection) =>
                    (
                      await connection.execute<[string | null, string | null]>(
                        "SELECT ACTOR_ID,ACTIVE_ROLE FROM STL_AUDIT_LOGS WHERE TARGET=:id AND ACTION=:event",
                        { id, event: completionEvent },
                      )
                    ).rows!,
                )
              : (
                  await db.auditLog.findMany({
                    where: { target: id, action: completionEvent },
                    select: { actorId: true, activeRole: true },
                  })
                ).map(({ actorId, activeRole }) => [actorId, activeRole]);
            expect(events).toHaveLength(17 + offset);
            expect(
              events.filter(([actorId]) => actorId === "SYNTHETIC_PROVIDER"),
            ).toEqual([["SYNTHETIC_PROVIDER", null]]);
            if (
              capacity === "INDIVIDUAL" &&
              (!oracle || process.env.ORACLE_CONSOL_WORKER_ENV)
            ) {
              const outbox = async () =>
                ownerPool
                  ? ownerPool.use((c) =>
                      queryRows<{
                        id: string;
                        kind: string;
                        status: string;
                        availableAt: Date;
                        notifiedAt: Date | null;
                      }>(
                        c,
                        `SELECT ID AS "id", KIND AS "kind", STATUS AS "status",
                    AVAILABLE_AT AS "availableAt", NOTIFIED_AT AS "notifiedAt"
                    FROM STL_TRAINING_REMINDER_OUTBOX WHERE RECIPIENT_ID=:recipientId AND KIND LIKE 'CASE_%'`,
                        { recipientId: owner.userId },
                      ),
                    )
                  : db.trainingReminderOutbox.findMany({
                      where: {
                        recipientId: owner.userId,
                        kind: { startsWith: "CASE_" },
                      },
                    });
              const queued = await outbox();
              expect(queued.map(({ kind }) => kind).sort()).toEqual([
                "CASE_CLOSED",
                "CASE_FIRST_PAYMENT",
                "CASE_LETTER",
                "CASE_LETTER",
                "CASE_SECOND_PAYMENT",
                "CASE_SKB_EXPIRY",
              ]);
              const expiry = queued.find(
                ({ kind }) => kind === "CASE_SKB_EXPIRY",
              )!;
              expect(expiry.availableAt.toISOString()).toBe(
                outcomes[2].conditionUntil + "T16:00:00.000Z",
              );
              if (ownerPool)
                await ownerPool.transaction((c) =>
                  c.execute(
                    `UPDATE STL_TRAINING_REMINDER_OUTBOX
                SET AVAILABLE_AT=TO_TIMESTAMP_TZ('1970-01-01 00:00:00 +00:00','YYYY-MM-DD HH24:MI:SS TZH:TZM')
                WHERE RECIPIENT_ID=:recipientId AND KIND LIKE 'CASE_%'`,
                    { recipientId: owner.userId },
                  ),
                );
              else
                await db.trainingReminderOutbox.updateMany({
                  where: {
                    recipientId: owner.userId,
                    kind: { startsWith: "CASE_" },
                  },
                  data: { availableAt: new Date(0) },
                });
              const sent: string[] = [];
              const expectedEmail =
                owner.cookie.slice("staylink=".length) + "@example.test";
              const sender = async ({
                to,
                messageId,
                text,
              }: {
                to: string;
                messageId: string;
                text: string;
              }) => {
                if (to !== expectedEmail) return;
                expect(text).not.toContain(id);
                sent.push(messageId);
              };
              if (ownerPool) {
                const worker = await createOraclePool(
                  oracleConfig(
                    parse(
                      await readFile(process.env.ORACLE_CONSOL_WORKER_ENV!),
                    ),
                    "runtime",
                  ),
                );
                try {
                  const service = createOracleTrainingReminders(worker);
                  await Promise.all([
                    service.deliver(sender),
                    service.deliver(sender),
                  ]);
                } finally {
                  await worker.close();
                }
              } else {
                await Promise.all([
                  deliverTrainingReminders(sender),
                  deliverTrainingReminders(sender),
                ]);
              }
              const handled = await outbox();
              for (const { kind, status } of handled)
                expect(status).toBe(
                  kind === "CASE_LETTER" || kind === "CASE_CLOSED"
                    ? "SENT"
                    : "CANCELLED",
                );
              expect(sent).toHaveLength(3);
              expect(new Set(sent).size).toBe(3);
            }
            if (ownerPool && senior && director && auditAdmin) {
              const archive = completion + "/records";
              const waiver = review + "/financial-waivers";
              const reason = "Justifikasi sintetik untuk pengesahan audit kuasa latihan.";
              const postArchive = (headers: typeof owner, version: number, action: string, extra: object = {}) =>
                post(archive, headers, { version, action, reason, ...extra });
              async function grant(officer: typeof owner, role: string, change: "expired" | "revoked" | "outside" | "restore") {
                await ownerPool!.transaction((c) => c.execute(
                  `UPDATE STL_USER_ROLE_ASSIGNMENTS SET STATUS=:status, DISTRICT_ID=:district,
                    ENDS_AT=CASE WHEN :expired=1 THEN SYSTIMESTAMP-INTERVAL '1' SECOND ELSE NULL END
                    WHERE USER_ID=:actor AND ROLE_ID=:role`,
                  { status: change === "revoked" ? "REVOKED" : "ACTIVE", district: change === "outside" ? "SPT" : "SPU",
                    expired: change === "expired" ? 1 : 0, actor: officer.userId, role },
                ));
              }
              const effects = () => ownerPool.use((connection) => queryRows(connection,
                `SELECT
                  (SELECT COUNT(*) FROM STL_SYNTH_FINANCIAL_ENTRIES WHERE SUBMISSION_ID=:id) AS "settlements",
                  (SELECT COUNT(*) FROM STL_SYNTH_REOPEN_LINKS WHERE SUBMISSION_ID=:id) AS "links",
                  (SELECT COUNT(*) FROM STL_AUDIT_LOGS WHERE TARGET=:id AND OUTCOME='SUCCESS') AS "successes",
                  (SELECT COUNT(*) FROM STL_NOTIFICATIONS) AS "notifications",
                  (SELECT COUNT(*) FROM STL_TRAINING_REMINDER_OUTBOX) AS "outbox",
                  (SELECT COUNT(*) FROM STL_EMAIL_DELIVERY_LOGS) AS "deliveries"
                FROM DUAL`, { id }));
              async function withAppointmentDenials(officer: typeof owner, role: string, deny: (status: number) => Promise<void>) {
                const before = await effects();
                try {
                  for (const [context, status] of [["expired", 403], ["revoked", 403], ["outside", 404]] as const) {
                    await grant(officer, role, context);
                    await deny(status);
                    expect(await effects()).toEqual(before);
                  }
                } finally {
                  await grant(officer, role, "restore");
                }
              }
              const approvedRefund = { ...adjustmentRequest, requestId: randomUUID(), amountSen: 1000 };
              expect((await adjustment(adjustmentUrl, owner, approvedRefund)).statusCode).toBe(200);
              for (const [officer, action] of [[financeOfficer, "REVIEW"], [ppsk, "APPROVE"]] as const) {
                expect((await adjustment(adjustmentReview, officer, {
                  requestId: approvedRefund.requestId, action, reason,
                })).statusCode).toBe(200);
              }
              const proposed = await post(waiver, ppsk, { action: "PROPOSE", stage: 2, reason });
              expect(proposed.statusCode, proposed.body).toBe(200);
              const { waiverId } = proposed.json().waivers[0];
              const waive = (headers: typeof owner, action: string) => post(waiver, headers, { action, waiverId, reason });
              const financeBefore = (await adjustment(adjustmentReview, financeOfficer)).json();
              for (let attempt = 0; attempt < 2; attempt++) {
                const early = await waive(senior, "APPROVE");
                expect(early.statusCode).toBe(409);
                expect(early.json()).toEqual({ message: "Cadangan pengecualian tidak lagi sah." });
              }
              expect((await adjustment(adjustmentReview, financeOfficer)).json()).toEqual(financeBefore);
              expect((await waive(financeOfficer, "REVIEW")).statusCode).toBe(200);
              await withAppointmentDenials(senior, "PEGAWAI_KEWANGAN_KANAN", async (status) => {
                const response = await waive(senior, "APPROVE");
                expect(response.statusCode).toBe(status);
                expect(response.json()).toEqual({ message: status === 404
                  ? "Tugasan kewangan latihan tidak tersedia." : "Anda tidak mempunyai kebenaran untuk tindakan ini." });
              });
              const collection = review + "/financial-recollections";
              const recollectionId = randomUUID();
              expect((await post(collection, ppsk, { action: "ISSUE", recollectionId, stage: 2, amountSen: 1, reason })).statusCode).toBe(200);
              const openFinance = (await adjustment(adjustmentReview, financeOfficer)).json();
              const beforeRecollectionDenial = await effects();
              const openRecollection = await waive(senior, "APPROVE");
              expect(openRecollection.statusCode).toBe(409);
              expect(openRecollection.json()).toEqual({ message: "Cadangan pengecualian tidak lagi sah." });
              expect(await effects()).toEqual(beforeRecollectionDenial);
              expect((await adjustment(adjustmentReview, financeOfficer)).json()).toEqual(openFinance);
              expect((await post(collection, financeOfficer, { action: "CANCEL", recollectionId, reason })).statusCode).toBe(200);
              expect((await waive(senior, "APPROVE")).json().waivers[0].status).toBe("APPROVED");
              const duplicateDecision = await waive(senior, "APPROVE");
              expect(duplicateDecision.statusCode).toBe(403);
              expect(duplicateDecision.json()).toEqual({ message: "Pengesahan sendiri tidak dibenarkan." });

              let archiveVersion = overlay.json().version;
              for (let round = 0; round < 3; round++) {
                if (round) expect((await postArchive(ppsk, archiveVersion++, "REQUEST_REOPEN")).statusCode).toBe(200);
                expect((await postArchive(recordsOfficer, archiveVersion++, "REJECT_REOPEN")).statusCode).toBe(200);
              }
              expect((await postArchive(ppsk, archiveVersion, "REQUEST_EXCEPTIONAL_REOPEN", { reason: "Pendek" })).statusCode).toBe(400);
              expect((await postArchive(ppsk, archiveVersion++, "REQUEST_EXCEPTIONAL_REOPEN")).statusCode).toBe(200);
              expect((await postArchive(director, archiveVersion, "APPROVE_EXCEPTIONAL_REOPEN")).statusCode).toBe(409);
              expect((await postArchive(recordsOfficer, archiveVersion++, "REVIEW_EXCEPTIONAL_REOPEN", { recommendation: "SUPPORT" })).statusCode).toBe(200);

              const beforeDenials = (await app.inject({ url: archive, headers: director })).json();
              await withAppointmentDenials(director, "PENGARAH_BANGUNAN", async (status) => {
                const response = await postArchive(director, archiveVersion, "APPROVE_EXCEPTIONAL_REOPEN");
                expect(response.statusCode).toBe(status);
                expect(response.json()).toEqual({ message: status === 404
                  ? "Daftar rekod latihan tidak tersedia." : "Anda tidak mempunyai kebenaran untuk tindakan ini." });
              });
              expect((await app.inject({ url: archive, headers: director })).json()).toEqual(beforeDenials);
              const reopened = await postArchive(director, archiveVersion, "APPROVE_EXCEPTIONAL_REOPEN");
              expect(reopened.statusCode, reopened.body).toBe(200);
              expect(reopened.json()).toMatchObject({ reopenStatus: "APPROVED", successorDraftId: expect.any(String) });

              const audit = await app.inject({ url: "/api/audit", headers: auditAdmin });
              expect(audit.statusCode).toBe(200);
              const rows = audit.json<{ id: string; action: string; target: string; outcome: string;
                metadata: { requestId: string; classification: string } }[]>().filter((row) =>
                row.target === id && (row.action === authorityDenialActions.K21 || row.action === authorityDenialActions.K22));
              expect(rows.map((row) => row.metadata.classification).sort()).toEqual([
                "APPOINTMENT_EXPIRED", "APPOINTMENT_EXPIRED", "APPOINTMENT_OUTSIDE_DISTRICT", "APPOINTMENT_OUTSIDE_DISTRICT",
                "APPOINTMENT_REVOKED", "APPOINTMENT_REVOKED", "JUSTIFICATION_REQUIRED", "OPEN_RECOLLECTION",
                "REVIEW_REQUIRED", "REVIEW_REQUIRED", "REVIEW_REQUIRED", "SAME_ACTOR",
              ]);
              expect(new Set(rows.map(({ id }) => id)).size).toBe(12);
              expect(rows.every((row) => row.outcome === "DENIED" && row.id === row.metadata.requestId)).toBe(true);
              const selfAudit = await app.inject({ url: "/api/audit", headers: ppsk });
              expect(selfAudit.statusCode).toBe(200);
              expect(selfAudit.json<{ action: string }[]>().some((row) => row.action === authorityDenialActions.K22)).toBe(false);
              console.info("Oracle authority checks: twelve distinct denial records, both approvals, and audit visibility passed.");
            }
            if (companyId && proofId) {
              const revoked = await app.inject({
                method: "POST",
                url: `/api/companies/${companyId}/documents/${proofId}/revoke`,
                headers: owner,
              });
              expect(revoked.statusCode, revoked.body).toBe(200);
              expect(
                (await post(appUrl + "/submit", owner, submission)).statusCode,
              ).toBe(409);
              expect(
                (
                  await app.inject({
                    url: appUrl + "/completion",
                    headers: owner,
                  })
                ).statusCode,
              ).toBe(409);
            }
          } finally {
            await app.close();
          }
        } finally {
          vi.unstubAllEnvs();
          await runtime?.close();
          await ownerPool?.close();
          if (!oracle) await db.$disconnect();
        }
      },
      180_000,
    );
  });
}
