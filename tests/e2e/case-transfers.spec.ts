import { withOracleBrowserFixture } from "./oracle-fixtures";
import { createHmac, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Prisma } from "@prisma/client";

test("PPSK sends and the receiving PIC accepts a cross-district training handoff", async ({
  page,
  browser,
  baseURL,
  ignoreHTTPSErrors,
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
  async function grant(role: "PPSK" | "PIC_KAWASAN", district: "SPU" | "SPT") {
    const officer = {
      id: randomUUID(),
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
    // The packaged synthetic journey seeds a fully shaped snapshot. Give the
    // handoff test a separate immutable ID with no review events.
    const submission = { id: randomUUID() };
    if (oracle) {
      await withOracleBrowserFixture(async (connection) => {
        const [source] =
          (
            await connection.execute<[string, string]>(
              `SELECT ID, ACTOR_ID FROM STL_SYNTHETIC_SUBMISSIONS
           WHERE POLICY_VERSION LIKE 'SYNTHETIC-%'
             AND JSON_VALUE(SNAPSHOT,'$.capacity')='INDIVIDUAL'
             AND JSON_VALUE(SNAPSHOT,'$.districtId')='SPU'
             AND JSON_EXISTS(SNAPSHOT,'$.companyId')
             AND JSON_EXISTS(SNAPSHOT,'$.units[0].id')
           ORDER BY CREATED_AT DESC, ID DESC FETCH FIRST 1 ROW ONLY`,
            )
          ).rows ?? [];
        if (!source) throw Error("Run the synthetic portal journey first");
        const draftId = randomUUID();
        await connection.execute(
          `INSERT INTO STL_APPLICATION_DRAFTS
           (ID,INITIATED_BY_USER_ID,OFFICIAL_APPLICANT_USER_ID,CAPACITY,INITIATOR_SNAPSHOT,APPLICANT_SNAPSHOT,UPDATED_AT)
           VALUES (:draftId,:actor,:actor,'INDIVIDUAL','{}','{}',SYSTIMESTAMP)`,
          { draftId, actor: source[1] },
        );
        await connection.execute(
          `INSERT INTO STL_SYNTHETIC_SUBMISSIONS
           (ID,DRAFT_ID,DRAFT_VERSION,KEY,ACTOR_ID,DECLARATION_VERSION,POLICY_VERSION,SNAPSHOT)
           SELECT :id,:draftId,DRAFT_VERSION+500,:newKey,ACTOR_ID,DECLARATION_VERSION,POLICY_VERSION,SNAPSHOT
           FROM STL_SYNTHETIC_SUBMISSIONS WHERE ID=:sourceId`,
          {
            id: submission.id,
            draftId,
            newKey: randomUUID(),
            sourceId: source[0],
          },
        );
      });
    } else {
      const original = await db.syntheticSubmission.findFirstOrThrow({
        where: {
          policyVersion: { startsWith: "SYNTHETIC-" },
          AND: [
            { snapshot: { path: ["capacity"], equals: "INDIVIDUAL" } },
            { snapshot: { path: ["districtId"], equals: "SPU" } },
            {
              snapshot: { path: ["units", "0", "id"], string_starts_with: "" },
            },
          ],
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      });
      const draft = await db.applicationDraft.create({
        data: {
          initiatedByUserId: original.actorId,
          officialApplicantUserId: original.actorId,
          capacity: "INDIVIDUAL",
          initiatorSnapshot: {},
          applicantSnapshot: {},
        },
      });
      await db.syntheticSubmission.create({
        data: {
          ...original,
          id: submission.id,
          draftId: draft.id,
          key: randomUUID(),
          previousId: null,
          draftVersion: original.draftVersion + 500,
          snapshot: {
            ...(original.snapshot as Prisma.InputJsonObject),
            districtId: "SPU",
          },
        },
      });
    }
    const from = await grant("PPSK", "SPU");
    const target = await grant("PIC_KAWASAN", "SPT");
    await page.context().addCookies([from.cookie]);
    await receiving.addCookies([target.cookie]);
    await page.goto("/dashboard");
    const form = page.getByRole("region", { name: "Serah tugas kes latihan" });
    await form
      .getByRole("combobox", { name: "Daerah serah tugas" })
      .selectOption("SPU");
    await form.getByLabel("ID serahan").fill(submission.id);
    await form
      .getByRole("combobox", { name: "Daerah sasaran" })
      .selectOption("SPT");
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
    await expect(
      form.getByText("Serah tugas latihan telah direkodkan."),
    ).toBeVisible();

    const next = await receiving.newPage();
    await next.goto("/dashboard");
    const inbox = next.getByRole("region", { name: "Serah tugas kes latihan" });
    await inbox
      .getByRole("combobox", { name: "Daerah serah tugas" })
      .selectOption("SPT");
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
        .getByText("Kawasan SPT · PIC Kawasan"),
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
