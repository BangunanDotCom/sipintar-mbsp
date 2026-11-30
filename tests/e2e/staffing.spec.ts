import { createHmac, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { withOracleBrowserFixture } from "./oracle-fixtures";

for (const [kind, label] of [
  ["ACTING", "Pemangku latihan"],
  ["TEMPORARY", "Sementara latihan"],
] as const) {
  test(`staffing lab admin appoints ${kind} in two districts and revokes one`, async ({
    page,
    baseURL,
  }) => {
    test.skip(process.env.STAYLINK_SYNTHETIC_STAFFING !== "true");
    const { syntheticPortalDatabase } =
      await import("../../apps/api/src/synthetic-portal-gate");
    const oracle = process.env.STAYLINK_ORACLE_LAB_HTTP === "true";
    const host = baseURL ? new URL(baseURL).hostname : null;
    if (
      !baseURL ||
      (host !== "localhost" && host !== "127.0.0.1") ||
      (!oracle &&
        (!syntheticPortalDatabase() ||
          process.env.DATABASE_URL !== process.env.TEST_DATABASE_URL))
    )
      throw Error("Pangkalan data ujian pelantikan tidak sah.");
    const { db, hash, token } = await import("../../apps/api/src/core");
    const raw = token();
    const csrf = createHmac("sha256", raw)
      .update("staylink.csrf.v1")
      .digest("hex");
    const admin = {
      id: randomUUID(),
      email: `staffing-${randomUUID()}@example.test`,
    };
    const target = {
      id: randomUUID(),
      email: `staffing-${randomUUID()}@example.test`,
    };
    const accounts = [
      { ...admin, roleId: "PENTADBIR_ICT" },
      { ...target, roleId: "PENTADBIR_TEMPLAT" },
    ];
    try {
      if (oracle) {
        await withOracleBrowserFixture(async (connection) => {
          for (const { id, email, roleId } of accounts) {
            await connection.execute(
              `INSERT INTO STL_USERS (ID,NAME,EMAIL,PHONE,KIND,EMAIL_VERIFIED,UPDATED_AT)
             VALUES (:id,'DATA UJIAN Pelantikan',:email,'0123456789','OFFICER',1,SYSTIMESTAMP)`,
              { id, email },
            );
            await connection.execute(
              `INSERT INTO STL_USER_ROLE_ASSIGNMENTS (ID,USER_ID,ROLE_ID,REFERENCE)
             VALUES (:assignment,:id,:roleId,'Data ujian pelantikan')`,
              { assignment: randomUUID(), id, roleId },
            );
          }
          await connection.execute(
            `INSERT INTO STL_SESSIONS (ID,USER_ID,ACTIVE_ROLE,CSRF_HASH,MFA_VERIFIED,EXPIRES_AT)
           VALUES (:id,:userId,'PENTADBIR_ICT',:csrfHash,1,SYSTIMESTAMP + INTERVAL '5' MINUTE)`,
            { id: hash(raw), userId: admin.id, csrfHash: hash(csrf) },
          );
        });
      } else {
        for (const { id, email, roleId } of accounts) {
          await db.user.create({
            data: {
              id,
              email,
              name: "DATA UJIAN Pelantikan",
              phone: "0123456789",
              kind: "OFFICER",
              emailVerified: true,
              roles: { create: { roleId, reference: "Data ujian pelantikan" } },
            },
          });
        }
        await db.session.create({
          data: {
            id: hash(raw),
            userId: admin.id,
            activeRole: "PENTADBIR_ICT",
            csrfHash: hash(csrf),
            mfaVerified: true,
            expiresAt: new Date(Date.now() + 300_000),
          },
        });
      }
      await page.context().addCookies([
        {
          name: "staylink",
          value: raw,
          url: baseURL,
          httpOnly: true,
          secure: baseURL.startsWith("https:"),
        },
      ]);
      await page.goto("/dashboard");
      await page.getByRole("button", { name: "Pengguna & pelantikan" }).click();
      const row = page.getByRole("row").filter({ hasText: target.email });
      await row.getByRole("button", { name: "Lantik peranan" }).click();
      const form = page.locator(".action-panel");
      await form
        .getByRole("combobox", { name: "Peranan", exact: true })
        .selectOption("PIC_KAWASAN");
      await form
        .getByRole("combobox", { name: "Jabatan", exact: true })
        .selectOption("BANGUNAN");
      await form
        .getByRole("combobox", {
          name: "Skop daerah (kosong: semua)",
          exact: true,
        })
        .selectOption("SPU");
      await form
        .getByRole("combobox", {
          name: "Jenis pelantikan latihan",
          exact: true,
        })
        .selectOption(kind);
      await form
        .getByRole("combobox", {
          name: "Daerah tambahan pertama (latihan)",
          exact: true,
        })
        .selectOption("SPT");
      await form
        .getByLabel("Rujukan pelantikan rasmi", { exact: true })
        .fill("Pelantikan latihan E2E");
      await form
        .getByLabel("Tarikh kuat kuasa", { exact: true })
        .fill(new Date().toISOString().slice(0, 10));
      await form
        .getByLabel("Tarikh tamat (pilihan)", { exact: true })
        .fill(new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
      const created = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/api/admin/users/${target.id}/roles`) &&
          response.request().method() === "POST",
      );
      await form.getByRole("button", { name: "Simpan", exact: true }).click();
      expect((await created).status()).toBe(200);
      await row.getByText("Pelantikan (3)", { exact: true }).click();
      const appointment = row
        .locator(".appointment")
        .filter({ hasText: "SPU · Pelantikan latihan E2E" });
      await expect(appointment.getByText(label)).toBeVisible();
      await expect(
        row
          .locator(".appointment")
          .filter({ hasText: "SPT · Pelantikan latihan E2E" }),
      ).toBeVisible();
      await appointment
        .getByRole("button", { name: "Tamatkan pelantikan" })
        .click();
      const revoked = page.waitForResponse(
        (response) =>
          response.url().includes("/api/admin/appointments/") &&
          response.request().method() === "DELETE",
      );
      await form.getByRole("button", { name: /Tamatkan|Sahkan/ }).click();
      expect((await revoked).status()).toBe(200);
      await expect(appointment.getByText(/REVOKED/)).toBeVisible();
    } finally {
      if (!oracle) await db.$disconnect();
    }
  });
}
