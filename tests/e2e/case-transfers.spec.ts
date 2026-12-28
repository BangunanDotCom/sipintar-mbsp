import { withOracleBrowserFixture } from "./oracle-fixtures";
import { createHmac, randomUUID } from "node:crypto";
import { expect, test } from "./browser-test";

test.use({
  sourcePicId: async ({ baseURL }, use) => {
    await use(
      baseURL && process.env.STAYLINK_TEST_ISOLATED_API === "true"
        ? randomUUID()
        : undefined,
    );
  },
});

test("PPSK sends and the receiving PIC accepts a cross-district training handoff", async ({
  page,
  browser,
  baseURL,
  ignoreHTTPSErrors,
  sourcePicId,
}) => {
  test.skip(process.env.STAYLINK_SYNTHETIC_CASE_TRANSFERS !== "true");
  const { syntheticPortalDatabase } =
    await import("../../apps/api/src/synthetic-portal-gate");
  const oracle = process.env.STAYLINK_ORACLE_LAB_HTTP === "true";
  if (
    !baseURL ||
    !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname) ||
    (oracle
      ? process.env.STAYLINK_ORACLE_LAB_SYNTHETIC !== "true"
      : !syntheticPortalDatabase() ||
        process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL)
  )
    throw Error("Persekitaran serah tugas latihan tidak sah.");
  const { db, hash, token } = await import("../../apps/api/src/core");
  const receiving = await browser.newContext({ baseURL, ignoreHTTPSErrors });
  const baselineDistrict = process.env.STAYLINK_SYNTHETIC_DISTRICT;
  if (sourcePicId && !baselineDistrict) throw Error("Missing source district");
  const sourceDistrict = sourcePicId
    ? baselineDistrict!
    : baselineDistrict === "SPT"
      ? "SPU"
      : "SPT";
  const targetDistrict = sourceDistrict === "SPS" ? "SPT" : "SPS";
  async function grant(
    role: "PPSK" | "PIC_KAWASAN",
    district: string,
    id: string = randomUUID(),
  ) {
    const officer = {
      id,
      name: "DATA UJIAN Serah Tugas " + randomUUID().slice(0, 8),
      email: `transfer-${randomUUID()}@example.test`,
    };
    const raw = token();
    const csrf = createHmac("sha256", raw)
      .update("staylink.csrf.v1")
      .digest("hex");
    if (oracle) {
      await withOracleBrowserFixture(async (connection) => {
        await connection.execute(
          `INSERT INTO STL_USERS (ID,NAME,EMAIL,PHONE,KIND,EMAIL_VERIFIED,UPDATED_AT)
           VALUES (:id,:name,:email,'0123456789','OFFICER',1,SYSTIMESTAMP)`,
          officer,
        );
        await connection.execute(
          `INSERT INTO STL_USER_ROLE_ASSIGNMENTS (ID,USER_ID,ROLE_ID,DISTRICT_ID,REFERENCE)
           VALUES (:assignment,:id,:roleId,:district,'Data ujian serah tugas')`,
          { assignment: randomUUID(), id: officer.id, roleId: role, district },
        );
        await connection.execute(
          `INSERT INTO STL_SESSIONS (ID,USER_ID,ACTIVE_ROLE,CSRF_HASH,MFA_VERIFIED,EXPIRES_AT)
           VALUES (:id,:userId,:roleId,:csrf,1,SYSTIMESTAMP + INTERVAL '5' MINUTE)`,
          { id: hash(raw), userId: officer.id, roleId: role, csrf: hash(csrf) },
        );
      });
    } else {
      await db.user.create({
        data: {
          ...officer,
          phone: "0123456789",
          kind: "OFFICER",
          emailVerified: true,
          roles: {
            create: {
              roleId: role,
              districtId: district,
              reference: "Data ujian serah tugas",
            },
          },
        },
      });
      await db.session.create({
        data: {
          id: hash(raw),
          userId: officer.id,
          activeRole: role,
          csrfHash: hash(csrf),
          mfaVerified: true,
          expiresAt: new Date(Date.now() + 300_000),
        },
      });
    }
    return {
      officer,
      cookie: {
        name: "staylink",
        value: raw,
        url: baseURL!,
        httpOnly: true,
        secure: baseURL!.startsWith("https:"),
      },
    };
  }
  try {
    // This case owns its prerequisite, so it can run first on a fresh database.
    const submission = { id: randomUUID() };
    const applicant = {
      id: randomUUID(),
      name: "DATA UJIAN Pemohon Serah Tugas",
      email: `transfer-applicant-${randomUUID()}@example.test`,
      phone: "0123456789",
    };
    const draftId = randomUUID();
    const floorId = randomUUID();
    const snapshot = {
      districtId: sourceDistrict,
      capacity: "INDIVIDUAL",
      companyId: null,
      units: [
        { id: randomUUID(), unitLabel: "Unit Latihan", floorIds: [floorId] },
      ],
      floors: [{ id: floorId, floorLabel: "Tingkat Latihan" }],
      evidence: [
        {
          id: randomUUID(),
          version: 1,
          category: "SYNTHETIC-TRANSFER",
          scope: "DRAFT",
          targetId: draftId,
          scanStatus: "CLEAN",
          verificationStatus: "VERIFIED",
        },
      ],
    };
    const key = randomUUID();
    if (oracle) {
      await withOracleBrowserFixture(async (connection) => {
        await connection.execute(
          `INSERT INTO STL_USERS (ID,NAME,EMAIL,PHONE,KIND,EMAIL_VERIFIED,UPDATED_AT)
           VALUES (:id,:name,:email,:phone,'APPLICANT',1,SYSTIMESTAMP)`,
          applicant,
        );
        await connection.execute(
          `INSERT INTO STL_APPLICATION_DRAFTS
           (ID,INITIATED_BY_USER_ID,OFFICIAL_APPLICANT_USER_ID,CAPACITY,INITIATOR_SNAPSHOT,APPLICANT_SNAPSHOT,UPDATED_AT)
           VALUES (:draftId,:actor,:actor,'INDIVIDUAL','{}','{}',SYSTIMESTAMP)`,
          { draftId, actor: applicant.id },
        );
        await connection.execute(
          `INSERT INTO STL_SYNTHETIC_SUBMISSIONS
           (ID,DRAFT_ID,DRAFT_VERSION,KEY,ACTOR_ID,DECLARATION_VERSION,POLICY_VERSION,SNAPSHOT)
           VALUES (:id,:draftId,1,:key,:actor,'TRANSFER-FIXTURE','SYNTHETIC-TRANSFER',:snapshot)`,
          {
            id: submission.id,
            draftId,
            key,
            actor: applicant.id,
            snapshot: JSON.stringify(snapshot),
          },
        );
      });
    } else {
      await db.$transaction(async (tx) => {
        await tx.user.create({
          data: { ...applicant, kind: "APPLICANT", emailVerified: true },
        });
        await tx.applicationDraft.create({
          data: {
            id: draftId,
            initiatedByUserId: applicant.id,
            officialApplicantUserId: applicant.id,
            capacity: "INDIVIDUAL",
            initiatorSnapshot: {},
            applicantSnapshot: {},
          },
        });
        await tx.syntheticSubmission.create({
          data: {
            id: submission.id,
            draftId,
            key,
            actorId: applicant.id,
            draftVersion: 1,
            declarationVersion: "TRANSFER-FIXTURE",
            policyVersion: "SYNTHETIC-TRANSFER",
            snapshot,
          },
        });
      });
    }
    await grant("PIC_KAWASAN", sourceDistrict, sourcePicId);
    const from = await grant("PPSK", sourceDistrict);
    const target = await grant("PIC_KAWASAN", targetDistrict);
    await page.context().addCookies([from.cookie]);
    await receiving.addCookies([target.cookie]);
    await page.goto("/dashboard");
    const form = page.getByRole("region", { name: "Serah tugas kes latihan" });
    await form
      .getByRole("combobox", { name: "Daerah serah tugas" })
      .selectOption(sourceDistrict);
    await form.getByLabel("ID serahan").fill(submission.id);
    await form
      .getByRole("combobox", { name: "Daerah sasaran" })
      .selectOption(targetDistrict);
    const options = form.getByRole("combobox", { name: "Pegawai penerima" });
    await expect(
      options.getByRole("option", { name: target.officer.name }),
    ).toHaveCount(1);
    await options.selectOption(target.officer.id);
    await form
      .getByLabel("Sebab pemindahan")
      .fill("Pemindahan antara daerah menggunakan data latihan.");
    const proposal = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/case-transfers"),
    );
    await form.getByRole("button", { name: "Tawar serah tugas" }).click();
    const result = await proposal;
    expect(result.status(), result.ok() ? "" : await result.text()).toBe(200);
    if (sourcePicId) {
      const [link] = await db.$queryRaw<
        { source_officer_id: string; target_officer_id: string }[]
      >`
        SELECT source_officer_id, target_officer_id FROM synthetic_case_transfers
        WHERE submission_id = ${submission.id}
      `;
      expect(link).toEqual({
        source_officer_id: sourcePicId,
        target_officer_id: target.officer.id,
      });
    }
    await expect(
      form.getByText("Serah tugas latihan telah direkodkan."),
    ).toBeVisible();

    const next = await receiving.newPage();
    await next.goto("/dashboard");
    const inbox = next.getByRole("region", { name: "Serah tugas kes latihan" });
    await inbox
      .getByRole("combobox", { name: "Daerah serah tugas" })
      .selectOption(targetDistrict);
    const task = inbox.getByRole("article").filter({ hasText: submission.id });
    await expect(task.getByText(/Menunggu tindakan/)).toBeVisible();
    await task
      .getByLabel("Sebab keputusan")
      .fill("Terima tugasan untuk ujian rentas daerah.");
    await task.getByRole("button", { name: "Terima serah tugas" }).click();
    await expect(task.getByText(/Diterima.*Pemilik semasa/)).toBeVisible();
    await expect(
      next
        .getByRole("region", { name: "Tugasan semakan sintetik" })
        .getByText(`Kawasan ${targetDistrict} · PIC Kawasan`),
    ).toBeVisible();
    const search = next.getByRole("search", { name: "Carian tugasan latihan" });
    await search.getByRole("searchbox").fill(submission.id);
    await search.getByRole("button", { name: "Cari tugasan" }).click();
    await expect(
      next
        .getByRole("region", { name: "Tugasan semakan sintetik" })
        .getByText(/Menunggu semakan · v1/),
    ).toBeVisible();
  } finally {
    await receiving.close();
    if (!oracle) await db.$disconnect();
  }
});
