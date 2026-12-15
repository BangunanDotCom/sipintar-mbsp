import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("applicant can open the closed training case and download both decision letters via HTTPS", async ({
  page,
}) => {
  const kitPath = process.env.STAYLINK_COMPLETION_KIT_FILE;
  test.skip(!kitPath);
  const kit = JSON.parse(await readFile(kitPath!, "utf8")) as {
    accounts: { label: string; email: string; password: string }[];
    scenarios: { id: string; draftPath: string }[];
  };
  const applicant = kit.accounts.find(({ label }) => label === "pemohon")!;
  const fixture = kit.scenarios.find(({ id }) => id === "single-unit")!;
  await page.goto("/log-masuk");
  await page.getByLabel(/E-mel/i).fill(applicant.email);
  await page.getByLabel(/^Kata laluan$/i).fill(applicant.password);
  const response = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/auth/login") && r.request().method() === "POST",
  );
  await page.getByRole("button", { name: /^Log masuk$/i }).click();
  expect((await response).status()).toBe(200);
  const session = await page.request.get("/api/auth/me");
  const data = await session.json();
  if (data.activeRole !== "PEMOHON") {
    const headers = {
      Origin: "https://localhost:5444",
      "X-CSRF-Token": data.csrf,
    };
    expect(
      (
        await page.request.post("/api/auth/role", {
          headers,
          data: { roleId: "PEMOHON" },
        })
      ).status(),
    ).toBe(200);
  }
  await page.goto(fixture.draftPath);
  await expect(page.getByText("Ditutup dalam simulasi")).toBeVisible();
  await expect(
    page.getByText(/Invois kedua tiruan.*Direkonsiliasi/),
  ).toBeVisible();
  if (process.env.STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS === "true") {
    await page.getByText("Permintaan dan penyata pelarasan latihan", { exact: true }).click();
    await expect(page.getByText(/Bayaran balik.*4000 sen.*Reversal latihan direkodkan/)).toBeVisible();
    await expect(page.getByText(/Peringkat 1 · Baki boleh dipohon 0 sen · Baki bersih 1000 sen/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Lulus dan rekod reversal" })).toHaveCount(0);
  }
  const pending = page.waitForEvent("download");
  await page
    .getByRole("link", { name: "Muat turun surat induk LATIHAN v1" })
    .click();
  expect((await pending).suggestedFilename()).toBe("staylink-latihan-v1.txt");
  const pdf = page.waitForEvent("download");
  await page.getByRole("link", { name: "PDF susulan LATIHAN v2" }).click();
  expect((await pdf).suggestedFilename()).toBe("staylink-latihan-v2.pdf");
  await expect(
    page.getByRole("link", { name: "Muat turun surat susulan LATIHAN v2" }),
  ).toBeVisible();
});

test("PPSK filters and downloads the district summary via HTTPS", async ({ page }) => {
  const kitPath = process.env.STAYLINK_COMPLETION_KIT_FILE;
  test.skip(!kitPath);
  test.setTimeout(75_000);
  const { totp } = await import("../../apps/api/src/auth");
  const kit = JSON.parse(await readFile(kitPath!, "utf8")) as {
    accounts: { label: string; email: string; password: string; mfaSecretBase32: string }[];
  };
  const officer = kit.accounts.find(({ label }) => label === "ppsk")!;
  const login = await page.request.post("/api/auth/login", {
    data: { email: officer.email, password: officer.password },
  });
  expect(login.status()).toBe(200);
  const session = await login.json();
  const headers = { Origin: "https://localhost:5444", "X-CSRF-Token": session.csrf };
  expect((await page.request.get("/api/synthetic-portal/completion/queue?format=csv")).status()).toBe(403);
  // The packaged job uses this PPSK account in its API suite immediately before
  // Playwright. Use a fresh TOTP time step so the replay guard stays enforced.
  const untilNextStep = 30_000 - (Date.now() % 30_000);
  await new Promise((resolve) => setTimeout(resolve, untilNextStep + 100));

  expect((await page.request.post("/api/auth/mfa/verify", {
    headers, data: { code: totp(officer.mfaSecretBase32).generate() },
  })).status()).toBe(200);
  expect((await page.request.post("/api/auth/role", {headers, data:{roleId:"PPSK"}})).status()).toBe(200);

  await page.goto("/dashboard");
  const queue = page.getByRole("heading", {name:"Tugasan keputusan latihan"}).locator("..");
  await expect(queue).toBeVisible();
  await queue.getByLabel("Status kes latihan").selectOption("closed");
  // The API journey also closes synthetic clone cases (K13/K14 fixtures), so
  // the UI must agree with the district-wide closed total from the API.
  const summary = (await (await page.request.get("/api/synthetic-portal/completion/queue?view=closed")).json()) as
    { summary: { closed: number } };
  expect(summary.summary.closed).toBeGreaterThanOrEqual(1);
  await expect(queue.getByText(`${summary.summary.closed} ditutup`, { exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await queue.getByRole("link", {name:"Muat turun ringkasan daerah CSV"}).click();
  expect((await download).suggestedFilename()).toBe("staylink-latihan-SPU-closed.csv");
  await page.getByText("Arkib kes latihan ditutup",{exact:true}).click();
  await expect(page.getByText("SPU · Halaman 1",{exact:true})).toBeVisible();
  // The API journey also leaves closed clone fixtures (K10/K13/K14) in SPU;
  // scope the archive checks to the journey case, the only one with BKT files.
  const archived = page.getByRole("article", { name: /^Serahan sintetik / });
  const journey = process.env.STAYLINK_SYNTHETIC_BKT_ATTACHMENTS === "true"
    ? archived.filter({ hasText: "Versi-ganti.pdf" })
    : archived.first();
  await expect(journey).toHaveCount(1);
  await journey.getByText("Lejar kewangan latihan",{exact:true}).click();
  await expect(journey.getByText(/Peringkat 1 · Resit · 5000 sen/)).toBeVisible();
  await expect(journey.getByText(/Catatan belum dipindah: 0. Percanggahan: 0/)).toBeVisible();
  if (process.env.STAYLINK_SYNTHETIC_FINANCIAL_ADJUSTMENTS === "true") {
    await journey.getByRole("button", { name: "Buka butiran invois" }).click();
    await journey.getByText("Permintaan dan penyata pelarasan latihan", { exact: true }).click();
    const financeExport = page.waitForEvent("download");
    await journey.getByRole("link", { name: "Muat turun penyata CSV pelarasan" }).click();
    expect((await financeExport).suggestedFilename()).toBe("penyata-pelarasan-latihan.csv");
  }
  if (process.env.STAYLINK_SYNTHETIC_BKT_ATTACHMENTS === "true") {
    const bkt = journey.getByRole("region", { name:"Lampiran BKT latihan" });
    const replaced = bkt.getByRole("listitem").filter({hasText:"Latihan.pdf"});
    const current = bkt.getByRole("listitem").filter({hasText:"Versi-ganti.pdf"});
    await expect(replaced).toContainText("Diganti");
    await expect(replaced).toContainText("Snapshot KP");
    await expect(replaced.getByRole("link")).toHaveCount(0);
    await expect(current).toContainText("CLEAN");
    const bktPdf = page.waitForEvent("download");
    await current.getByRole("link",{name:"Muat turun PDF"}).click();
    expect((await bktPdf).suggestedFilename()).toBe("lampiran-bkt-latihan.pdf");
  }
  await journey.getByText("Jadual konsolidasi teknikal latihan", { exact: true }).click();
  await expect(journey.getByText(/Snapshot Kertas Pertimbangan v/)).toBeVisible();
  if (process.env.STAYLINK_SYNTHETIC_RECORDS === "true") {
    await journey.getByText("Daftar kawalan rekod latihan",{exact:true}).click();
    await expect(journey.getByText("Rekod ditahan",{exact:true})).toBeVisible();
    await expect(journey.getByText("Draf susulan tersedia kepada pemohon. Rekod asal kekal ditutup.")).toBeVisible();
  }


});
