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
  if (
    !baseURL ||
    !syntheticPortalDatabase() ||
    process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL
  )
    throw Error("Persekitaran serah tugas latihan tidak sah.");
  const { db, hash, token } = await import("../../apps/api/src/core");
  const receiving = await browser.newContext({ baseURL, ignoreHTTPSErrors });
  async function grant(role: "PPSK" | "PIC_KAWASAN", district: "SPU" | "SPT") {
    const officer = await db.user.create({
      data: {
        name: "DATA UJIAN Serah Tugas " + randomUUID().slice(0, 8),
        email: `transfer-${randomUUID()}@example.test`,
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
    const raw = token();
    const csrf = createHmac("sha256", raw)
      .update("staylink.csrf.v1")
      .digest("hex");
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
    const original = await db.syntheticSubmission.findFirstOrThrow({
      where: {
        snapshot: { path: ["capacity"], equals: "INDIVIDUAL" },
      },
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
    const submission = await db.syntheticSubmission.create({
      data: {
        ...original,
        id: randomUUID(),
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
    await form.getByRole("button", { name: "Tawar serah tugas" }).click();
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
    await expect(next.getByRole("region", { name: "Tugasan semakan sintetik" }).getByText("Kawasan SPT · PIC Kawasan")).toBeVisible();
    const search = next.getByRole("search", { name: "Carian tugasan latihan" });
    await search.getByRole("searchbox").fill(submission.id);
    await search.getByRole("button", { name: "Cari tugasan" }).click();
    await expect(next.getByRole("region", { name: "Tugasan semakan sintetik" }).getByText(/Menunggu semakan · v1/)).toBeVisible();
  } finally {
    await receiving.close();
    await db.$disconnect();
  }
});
