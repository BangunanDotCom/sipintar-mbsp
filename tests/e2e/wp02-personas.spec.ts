import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { trainingPersonas } from "../../scripts/uat-preflight-kit";
import { expect, test } from "./browser-test";

const root = "/api/synthetic-portal";
const kitFile = process.env.STAYLINK_WP02_F06_KIT_FILE;
const pending = [
  "wakil",
  "pentadbir",
  "pic-spt",
  "pic-sps",
  "ppsk-spt",
  "kewangan-kanan",
  "pengarah",
] as const;
const canonical = trainingPersonas(
  "staylink_issue62_personal_completionci_test",
);
const reason = "Semakan peranan sintetik WP02-F06.";

async function direct(
  page: Page,
  path: string,
  status: number,
  hiddenId?: string,
) {
  const response = await page.goto(path);
  expect(response?.status(), path).toBe(status);
  const body = await response!.json();
  if (hiddenId) expect(JSON.stringify(body)).not.toContain(hiddenId);
  return body;
}

async function clickWrite(
  page: Page,
  path: string,
  click: () => Promise<void>,
) {
  const result = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === path && r.request().method() === "POST",
  );
  await click();
  const response = await result;
  expect(response.status(), await response.text()).toBe(200);
  return response.json();
}

for (const label of pending) {
  test(`WP02-F06 ${label} exercises its assigned browser authority`, async ({
    page,
    baseURL,
  }) => {
    test.skip(!kitFile, "Requires a fresh private WP02-F06 kit");
    test.setTimeout(75_000);
    expect(baseURL).toBe("https://localhost:5444");
    expect(process.env.STAYLINK_TEST_ISOLATED_API).toBe("true");
    const { accounts, scenarios } = JSON.parse(
      await readFile(kitFile!, "utf8"),
    ) as {
      accounts: {
        label: string;
        role: string;
        id: string;
        email: string;
        password: string;
        mfaSecretBase32: string | null;
      }[];
      scenarios: { id: string; draftPath: string }[];
    };
    expect(accounts.map(({ label, role }) => [label, role]).sort()).toEqual(
      canonical.map(({ label, role }) => [label, role]).sort(),
    );
    const fixture = JSON.parse(
      await readFile(join(dirname(kitFile!), "wp02-f06.json"), "utf8"),
    ) as Record<string, string>;
    const persona = canonical.find((entry) => entry.label === label)!;
    const account = accounts.find((entry) => entry.label === label)!;
    const { role, district } = persona;
    const review = (id: string) => `${root}/reviews/${id}`;
    const draft = (name: string) =>
      scenarios.find(({ id }) => id === name)!.draftPath;
    const draftApi = (name: string) =>
      `${root}/drafts/${draft(name).split("/")[3]}`;
    const authority = root + "/completion/authority/queue";
    const protectedPath =
      label === "pentadbir"
        ? "/api/admin/users"
        : label === "pengarah" || label === "kewangan-kanan"
          ? authority
          : root + "/reviews";

    await page.goto("/log-masuk");
    await page.getByLabel(/E-mel/i).fill(account.email);
    await page.getByLabel(/^Kata laluan$/i).fill(account.password);
    await clickWrite(page, "/api/auth/login", () =>
      page.getByRole("button", { name: /^Log masuk$/i }).click(),
    );
    await page.waitForURL("**/dashboard");
    if (label !== "wakil") {
      expect(account.mfaSecretBase32).toBeTruthy();
      expect((await page.request.get(protectedPath)).status()).toBe(403);
      const { totp } = await import("../../apps/api/src/auth");
      await page
        .getByLabel("Kod pengesah 6 digit")
        .fill(totp(account.mfaSecretBase32!).generate());
      await clickWrite(page, "/api/auth/mfa/verify", () =>
        page.getByRole("button", { name: "Sahkan MFA", exact: true }).click(),
      );
    }
    const beforeRole = await page.request.get("/api/auth/me");
    expect(beforeRole.status()).toBe(200);
    if ((await beforeRole.json()).activeRole !== role) {
      await clickWrite(page, "/api/auth/role", async () => {
        await page.getByLabel("Peranan aktif").selectOption(role);
      });
    }
    const me = await page.request.get("/api/auth/me");
    expect(me.status()).toBe(200);
    const session = await me.json();
    expect(session).toMatchObject({
      user: { id: account.id },
      activeRole: role,
      mfaRequired: false,
    });
    expect(session.roles).toContainEqual(
      expect.objectContaining({ id: role, districtId: district }),
    );
    await expect(
      page.getByRole("heading", { name: /Selamat datang/ }),
    ).toBeVisible();
    const headers = { Origin: baseURL!, "X-CSRF-Token": session.csrf };
    const post = (url: string, data: object) =>
      page.request.post(url, { headers, data });

    if (label === "wakil") {
      await page.goto(draft("company-active"));
      await expect(
        page.getByText("Syarikat latihan — kuasa sah", { exact: true }),
      ).toBeVisible();
      const current = await page.request.get(draftApi("company-active"));
      expect(current.status()).toBe(200);
      const marked = await post(draftApi("company-active") + "/evidence", {
        version: (await current.json()).draftVersion,
        verdict: "CLEAN",
      });
      expect(marked.status()).toBe(200);
      await direct(
        page,
        draftApi("company-expired"),
        404,
        draft("company-expired").split("/")[3],
      );
      await direct(
        page,
        draftApi("single-unit"),
        404,
        draft("single-unit").split("/")[3],
      );
      await direct(
        page,
        `/api/application-drafts/${draft("single-unit").split("/")[3]}/documents`,
        404,
      );
      await direct(page, "/api/admin/users", 403);
    } else if (label === "pentadbir") {
      const users = page.waitForResponse(
        (r) => new URL(r.url()).pathname === "/api/admin/users",
      );
      await page.getByRole("button", { name: "Pengguna & pelantikan" }).click();
      expect((await users).status()).toBe(200);
      await page
        .getByRole("button", { name: "Konfigurasi", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "Konfigurasi teknikal" }),
      ).toBeVisible();
      await direct(page, "/api/config/technical", 200);
      await direct(page, root + "/reviews", 403);
      expect(
        (
          await post(review(fixture.waiver) + "/financial-waivers", {
            action: "PROPOSE",
            stage: 2,
            reason,
          })
        ).status(),
      ).toBe(403);
      await direct(
        page,
        `${root}/completion/${fixture.registeredSpu}/records`,
        403,
      );
    } else if (label === "pic-spt" || label === "pic-sps") {
      const own =
        fixture[label === "pic-spt" ? "district-spt" : "district-sps"];
      const other =
        fixture[label === "pic-spt" ? "district-sps" : "district-spt"];
      await expect(
        page.getByText(`Kawasan ${district} · PIC Kawasan`),
      ).toBeVisible();
      const card = page.getByRole("article", {
        name: `Serahan sintetik ${own}`,
        exact: true,
      });
      await expect(card).toBeVisible();
      await expect(
        page.getByRole("article", {
          name: `Serahan sintetik ${other}`,
          exact: true,
        }),
      ).toHaveCount(0);
      await card.getByRole("button", { name: "Sejarah semakan awal" }).click();
      await card.getByLabel("Catatan semakan manual").fill(reason);
      await clickWrite(page, review(own) + "/precheck", () =>
        card.getByRole("button", { name: "Rekod semakan manual" }).click(),
      );
      await expect(card.getByText(reason)).toBeVisible();
      expect(
        (
          await post(review(other) + "/precheck", {
            mode: "MANUAL",
            version: 1,
            reason,
          })
        ).status(),
      ).toBe(404);
      if (label === "pic-spt") {
        expect(
          (
            await page.request.get(review(fixture.revised) + "/comparison")
          ).status(),
        ).toBe(404);
        const panel = page.getByRole("region", {
          name: "Serah tugas kes latihan",
        });
        await panel.getByLabel("Daerah serah tugas").selectOption("SPT");
        const transfer = panel
          .locator("article")
          .filter({ hasText: fixture.revised });
        await transfer.getByLabel("Sebab keputusan").fill(reason);
        const accepted = await clickWrite(
          page,
          `${root}/case-transfers/${fixture.picTransfer}/decision`,
          () =>
            transfer
              .getByRole("button", { name: "Terima serah tugas" })
              .click(),
        );
        expect(accepted).toMatchObject({
          phase: "PRE_REGISTRATION",
          status: "ACCEPTED",
          target_officer_id: account.id,
        });
        await expect(
          page.getByRole("article", {
            name: `Serahan sintetik ${fixture.revised}`,
            exact: true,
          }),
        ).toBeVisible();
        const comparison = await direct(
          page,
          review(fixture.revised) + "/comparison",
          200,
        );
        expect(comparison.current.draftVersion).toBeGreaterThan(
          comparison.previous.draftVersion,
        );
        await direct(
          page,
          review(fixture.predecessor) + "/precheck",
          404,
          fixture.predecessor,
        );
      } else {
        await direct(
          page,
          review(fixture.registeredSpu) + "/precheck",
          404,
          fixture.registeredSpu,
        );
        for (const name of ["single-unit", "district-spt"]) {
          const draftId = draft(name).split("/")[3];
          await direct(
            page,
            `/api/application-drafts/${draftId}/documents`,
            403,
            draftId,
          );
        }
      }
      await direct(page, review(other) + "/precheck", 404, other);
    } else if (label === "ppsk-spt") {
      expect(
        (await page.request.get(review(fixture.moving) + "/precheck")).status(),
      ).toBe(404);
      const panel = page.getByRole("region", {
        name: "Serah tugas kes latihan",
      });
      await panel.getByLabel("Daerah serah tugas").selectOption("SPT");
      const row = panel.locator("article").filter({ hasText: fixture.moving });
      await expect(row.getByText(/Menunggu tindakan/)).toBeVisible();
      await row.getByLabel("Sebab keputusan").fill(reason);
      const accepted = await clickWrite(
        page,
        `${root}/case-transfers/${fixture.transfer}/decision`,
        () => row.getByRole("button", { name: "Terima serah tugas" }).click(),
      );
      expect(accepted).toMatchObject({
        phase: "REGISTERED",
        status: "ACCEPTED",
        target_officer_id: account.id,
      });
      const rejectedCase = panel
        .locator("article")
        .filter({ hasText: fixture.rejectCase });
      await rejectedCase.getByLabel("Sebab keputusan").fill(reason);
      const rejected = await clickWrite(
        page,
        `${root}/case-transfers/${fixture.rejectTransfer}/decision`,
        () =>
          rejectedCase
            .getByRole("button", { name: "Tolak", exact: true })
            .click(),
      );
      expect(rejected).toMatchObject({
        phase: "REGISTERED",
        status: "REJECTED",
      });
      const inbox = await page.request.get(root + "/case-transfers?area=SPT");
      expect(inbox.status()).toBe(200);
      expect((await inbox.json()).rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: fixture.transfer,
            current_owner: true,
          }),
          expect.objectContaining({
            id: fixture.rejectTransfer,
            current_owner: false,
          }),
        ]),
      );
      const billing = await direct(
        page,
        review(fixture.moving) + "/billing",
        200,
      );
      expect(billing.invoice.status).toBe("SETTLED");
      await direct(
        page,
        review(fixture.rejectCase) + "/billing",
        404,
        fixture.rejectCase,
      );
      await direct(
        page,
        review(fixture.registeredSpu) + "/billing",
        404,
        fixture.registeredSpu,
      );
    } else if (label === "kewangan-kanan") {
      const card = page.getByRole("article", {
        name: `Tugasan WAIVER ${fixture.waiver}`,
      });
      await expect(card).toBeVisible();
      await expect(
        page.getByRole("article", {
          name: `Tugasan EXCEPTIONAL_REOPEN ${fixture.reopen}`,
        }),
      ).toHaveCount(0);
      const path = review(fixture.waiver) + "/financial-waivers";
      const finance = await page.request.get(
        review(fixture.waiver) + "/financial-adjustments",
      );
      expect(finance.status()).toBe(200);
      const waiver = (await finance.json()).waivers.find(
        (entry: { status: string }) => entry.status === "REVIEWED",
      );
      expect(waiver).toBeDefined();
      expect(
        (
          await post(path, {
            action: "REVIEW",
            waiverId: waiver.waiverId,
            reason,
          })
        ).status(),
      ).toBe(403);
      await expect(
        card.getByRole("button", { name: "Sahkan semakan pengecualian" }),
      ).toHaveCount(0);
      await card
        .getByText("Permintaan dan penyata pelarasan latihan", { exact: true })
        .click();
      await card.getByLabel("Alasan keputusan pengecualian").fill(reason);
      const approved = await clickWrite(page, path, () =>
        card.getByRole("button", { name: "Luluskan pengecualian" }).click(),
      );
      expect(approved.waivers).toContainEqual(
        expect.objectContaining({
          waiverId: waiver.waiverId,
          status: "APPROVED",
          history: ["PROPOSED", "REVIEWED", "APPROVED"].map((event) =>
            expect.objectContaining({ event }),
          ),
        }),
      );
      await direct(page, `${root}/completion/${fixture.reopen}/records`, 403);
    } else {
      const card = page.getByRole("article", {
        name: `Tugasan EXCEPTIONAL_REOPEN ${fixture.reopen}`,
      });
      await expect(card).toBeVisible();
      await expect(
        page.getByRole("article", { name: `Tugasan WAIVER ${fixture.waiver}` }),
      ).toHaveCount(0);
      const path = `${root}/completion/${fixture.reopen}/records`;
      const reopened = await page.request.get(path);
      expect(reopened.status()).toBe(200);
      const state = await reopened.json();
      expect(state).toMatchObject({
        exceptionalReviewed: true,
        reopenStatus: "PENDING",
        history: expect.arrayContaining([
          expect.objectContaining({
            action: "REQUEST_EXCEPTIONAL_REOPEN",
            reason: expect.stringContaining("Bukti baharu"),
          }),
          expect.objectContaining({
            action: "REVIEW_EXCEPTIONAL_REOPEN",
            recommendation: "SUPPORT",
          }),
        ]),
      });
      expect(
        (
          await post(path, {
            version: state.version,
            action: "REVIEW_EXCEPTIONAL_REOPEN",
            recommendation: "SUPPORT",
            reason,
          })
        ).status(),
      ).toBe(403);
      await card
        .getByText("Daftar kawalan rekod latihan", { exact: true })
        .click();
      await expect(
        card.getByRole("button", {
          name: "Semak dan sokong permohonan luar biasa",
        }),
      ).toHaveCount(0);
      await card.getByLabel("Sebab tindakan rekod").fill(reason);
      const approved = await clickWrite(page, path, () =>
        card
          .getByRole("button", {
            name: "Lulus permohonan buka semula luar biasa",
          })
          .click(),
      );
      expect(approved).toMatchObject({
        reopenStatus: "APPROVED",
        successorDraftId: expect.any(String),
      });
      await direct(
        page,
        review(fixture.waiver) + "/financial-adjustments",
        403,
      );
    }
  });
}
