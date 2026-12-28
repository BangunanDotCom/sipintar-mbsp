import { expect, test } from "./browser-test";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { trainingPersonas } from "../../scripts/uat-preflight-kit";
import { awaitDraftRequestBudget } from "./request-budget";

test("applicant can open the closed training case and download both decision letters", async ({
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
      Origin: new URL(page.url()).origin,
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

test("PPSK filters and downloads the district summary with MFA", async ({
  page,
  baseURL,
}) => {
  const kitPath = process.env.STAYLINK_COMPLETION_KIT_FILE;
  test.skip(!kitPath);
  test.setTimeout(75_000);
  const { totp } = await import("../../apps/api/src/auth");
  const kit = JSON.parse(await readFile(kitPath!, "utf8")) as {
    accounts: {
      label: string;
      email: string;
      password: string;
      mfaSecretBase32: string;
    }[];
    scenarios?: { submissionId?: string }[];
  };
  const officer = kit.accounts.find(({ label }) => label === "ppsk")!;
  const login = await page.request.post("/api/auth/login", {
    data: { email: officer.email, password: officer.password },
  });
  expect(login.status()).toBe(200);
  const session = await login.json();
  const headers = {
    Origin: new URL(baseURL!).origin,
    "X-CSRF-Token": session.csrf,
  };
  expect(
    (
      await page.request.get(
        "/api/synthetic-portal/completion/queue?format=csv",
      )
    ).status(),
  ).toBe(403);
  // The packaged job uses this PPSK account in its API suite immediately before
  // Playwright. Use a fresh TOTP time step so the replay guard stays enforced.
  const untilNextStep = 30_000 - (Date.now() % 30_000);
  await new Promise((resolve) => setTimeout(resolve, untilNextStep + 100));

  expect(
    (
      await page.request.post("/api/auth/mfa/verify", {
        headers,
        data: { code: totp(officer.mfaSecretBase32).generate() },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await page.request.post("/api/auth/role", {
        headers,
        data: { roleId: "PPSK" },
      })
    ).status(),
  ).toBe(200);

  await page.goto("/dashboard");
  const queue = page
    .getByRole("heading", { name: "Tugasan keputusan latihan" })
    .locator("..");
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

for (const { role, label, wrongDistrict } of [
  { role: "PIC_KAWASAN", label: "pic-spu", wrongDistrict: false },
  { role: "PIC_KAWASAN", label: "pic-spt", wrongDistrict: true },
  { role: "PIC_KAWASAN", label: "pic-sps", wrongDistrict: true },
  { role: "PERANCANG_BANDAR", label: "perancang", wrongDistrict: false },
  { role: "KEJURUTERAAN", label: "kejuruteraan", wrongDistrict: false },
  { role: "URUS_SETIA_JK", label: "urus-setia", wrongDistrict: false },
  {
    role: "PEGAWAI_PENANDATANGAN",
    label: "penandatangan",
    wrongDistrict: false,
  },
]) {
  test(`training dashboard requires MFA and respects the ${label} assignment`, async ({
    page,
    baseURL,
  }) => {
    const kitPath = process.env.STAYLINK_COMPLETION_KIT_FILE;
    test.skip(
      !kitPath || process.env.STAYLINK_COMPLETION_PARITY_BROWSER !== "true",
    );
    const { totp } = await import("../../apps/api/src/auth");
    const { accounts } = JSON.parse(await readFile(kitPath!, "utf8")) as {
      accounts: {
        label: string;
        email: string;
        password: string;
        mfaSecretBase32: string;
      }[];
    };
    const { email, password, mfaSecretBase32 } = accounts.find(
      (account) => account.label === label,
    )!;
    const login = await page.request.post("/api/auth/login", {
      data: { email, password },
    });
    expect(login.status()).toBe(200);
    const headers = {
      Origin: new URL(baseURL!).origin,
      "X-CSRF-Token": (await login.json()).csrf,
    };
    const queue = "/api/synthetic-portal/completion/queue";
    expect((await page.request.get(queue)).status()).toBe(403);
    expect(
      (
        await page.request.post("/api/auth/mfa/verify", {
          headers,
          data: { code: totp(mfaSecretBase32).generate() },
        })
      ).status(),
    ).toBe(200);
    const roleId = role;
    expect(
      (
        await page.request.post("/api/auth/role", { headers, data: { roleId } })
      ).status(),
    ).toBe(200);
    expect((await page.request.get(queue)).status()).toBe(
      wrongDistrict ? 404 : 200,
    );
    await page.goto("/dashboard");
    await expect(
      page.getByRole("heading", { name: /^Selamat datang/ }),
    ).toBeVisible();
    const completion = page.getByRole("heading", {
      name: "Tugasan keputusan latihan",
    });
    if (wrongDistrict) await expect(completion).toHaveCount(0);
    else await expect(completion).toBeVisible();
  });
}

test("officers complete a registered case through the browser", async ({
  browser,
}) => {
  const filename = process.env.STAYLINK_COMPLETION_KIT_FILE;
  test.skip(
    !filename || process.env.STAYLINK_COMPLETION_PARITY_UI_FLOW !== "true",
  );
  test.setTimeout(240_000);
  const { totp } = await import("../../apps/api/src/auth");
  const kit = JSON.parse(await readFile(filename!, "utf8")) as {
    accounts: {
      label: string;
      id: string;
      role: string;
      email: string;
      password: string;
      mfaSecretBase32?: string;
    }[];
    scenarios: { submissionId: string; draftPath: string }[];
  };
  const personas = trainingPersonas("staylink_issue62_personal_completionci_test");
  expect(kit.accounts.map(({ label, role }) => ({ label, role }))).toEqual(
    expect.arrayContaining(personas.map(({ label, role }) => ({ label, role }))),
  );
  expect(kit.accounts).toHaveLength(personas.length);
  expect(process.env.STAYLINK_SYNTHETIC_BKT, "Apply the registered kit BKT setting").toBe("true");
  expect(process.env.STAYLINK_SYNTHETIC_DISTRICT).toBe("SPU");
  for (const [variable, label] of [
    ["STAYLINK_SYNTHETIC_PIC_ID", "pic-spu"],
    ["STAYLINK_SYNTHETIC_SUPERVISOR_ID", "ppsk"],
    ["STAYLINK_PERSONAL_PIC_SPT_ID", "pic-spt"],
    ["STAYLINK_PERSONAL_PIC_SPS_ID", "pic-sps"],
  ]) {
    expect(process.env[variable], `${variable} must match the registered kit`)
      .toBe(kit.accounts.find((account) => account.label === label)?.id);
  }
  const technical = JSON.parse(process.env.STAYLINK_SYNTHETIC_COMPLETION_ASSIGNMENTS ?? "{}");
  for (const label of ["perancang", "kejuruteraan", "urus-setia", "penandatangan", "kewangan", "rekod"]) {
    const account = kit.accounts.find((entry) => entry.label === label)!;
    expect(technical[account.role], `Completion appointment for ${label}`).toBe(account.id);
  }
  const scenario = kit.scenarios.find((item) => item.submissionId);
  expect(scenario, "Use the private kit generated with the registered-case parity fixture").toBeDefined();
  const { submissionId, draftPath } = scenario!;
  const contexts: Awaited<ReturnType<typeof browser.newContext>>[] = [];
  async function login(label: string) {
    const account = kit.accounts.find((item) => item.label === label)!;
    const context = await browser.newContext({
      baseURL: test.info().project.use.baseURL,
      ignoreHTTPSErrors: true,
    });
    context.setDefaultTimeout(12_000);
    contexts.push(context);
    const page = await context.newPage();
    await page.goto("/log-masuk");
    await page.getByLabel(/E-mel/i).fill(account.email);
    await page.getByLabel(/^Kata laluan$/i).fill(account.password);
    const signedIn = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/auth/login") &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: /^Log masuk$/i }).click();
    expect((await signedIn).status()).toBe(200);
    await page.waitForURL("**/dashboard");
    if (account.mfaSecretBase32) {
      await page
        .getByLabel("Kod pengesah 6 digit")
        .fill(totp(account.mfaSecretBase32).generate());
      const verified = page.waitForResponse((response) =>
        response.url().endsWith("/api/auth/mfa/verify"),
      );
      await page
        .getByRole("button", { name: "Sahkan MFA", exact: true })
        .click();
      expect((await verified).status()).toBe(200);
      const select = page.getByLabel("Peranan aktif");
      const recovery = page.getByRole("button", {
        name: "Saya telah menyimpan kod",
      });
      await expect(select.or(recovery)).toBeVisible();
      if (await recovery.isVisible()) await recovery.click();
    }
    const control = page.getByLabel("Peranan aktif");
    await control.selectOption(account.role);
    await expect(
      page.getByRole("heading", { name: /^Selamat datang/ }),
    ).toBeVisible();
    return page;
  }

  type Page = Awaited<ReturnType<typeof login>>;
  const oracleExtension = process.env.STAYLINK_WP02_ORACLE_EXTENDED_BROWSER === "true";
  const apiRoot = "/api/synthetic-portal";
  const reviewRoute = `${apiRoot}/reviews/${submissionId}`;
  const csrfByPage = new Map<Page, string>();
  async function workflowPost(page: Page, path: string, data: object, status = 200) {
    if (!csrfByPage.has(page)) {
      const session = await page.request.get("/api/auth/me");
      expect(session.status()).toBe(200);
      csrfByPage.set(page, (await session.json()).csrf);
    }
    const response = await page.request.post(path, {
      headers: { Origin: new URL(page.url()).origin, "X-CSRF-Token": csrfByPage.get(page)! }, data,
    });
    expect(response.status(), await response.text()).toBe(status);
    return response.json();
  }

  type Locator = ReturnType<Page["getByText"]>;
  function caseCard(page: Page, manager = false) {
    return manager
      ? page.getByRole("article", { name: "Serahan sintetik " + submissionId })
      : page
          .locator("section.company-record")
          .filter({ has: page.getByText(submissionId, { exact: true }) });
  }
  async function expectPicReferralReady(page: Page) {
    const path = "/api/synthetic-portal";
    const billing = await page.request.get(`${path}/reviews/${submissionId}/billing`);
    expect(billing.status(), "The configured SPU PIC must have direct case access").toBe(200);
    expect((await billing.json()).invoice, "The registered fixture must be settled").toMatchObject({ status: "SETTLED" });
    const state = await page.request.get(`${path}/completion/${submissionId}`);
    expect(state.status()).toBe(200);
    const view = await state.json();
    expect(view).toMatchObject({ version: 1, referral: null });
    expect(view.bkt).toBeTruthy();
  }
  async function act(page: Page, button: Locator) {
    await expect(button).toBeEnabled({ timeout: 20_000 });
    const result = page.waitForResponse(
      (response) =>
        response
          .url()
          .endsWith("/api/synthetic-portal/completion/" + submissionId) &&
        response.request().method() === "POST",
    );
    await button.click();
    const response = await result;
    expect(response.status(), await response.text()).toBe(200);
  }
  async function note(page: Page, card: Locator, label: string, text: string) {
    const input = card.getByRole("textbox", { name: label, exact: true });
    await input.fill(text);
    await act(
      page,
      card
        .getByRole("form", { name: label, exact: true })
        .getByRole("button", { name: "Rekod tindakan latihan" }),
    );
  }

  try {
    if (process.env.STAYLINK_WP02_ORACLE_TRANSFER_ONLY === "true") {
      const source = await login("ppsk");
      const recipient = await login("ppsk-spt");
      const route = apiRoot + "/case-transfers";
      const billing = reviewRoute + "/billing";
      const original = await source.request.get(billing);
      expect(original.status()).toBe(200);
      const { invoice } = await original.json();
      expect(invoice).toMatchObject({ status: "SETTLED" });

      async function handoff(from: Page, to: Page, version: number, sourceDistrict: string, targetDistrict: string, label: string) {
        const offer = await workflowPost(from, route, {
          submissionId, expectedVersion: version, sourceDistrict, targetDistrict,
          targetOfficerId: kit.accounts.find((account) => account.label === label)!.id,
          reason: "Serah tugas kes berdaftar Oracle untuk penerimaan sintetik.",
        });
        expect(offer).toMatchObject({ phase: "REGISTERED", status: "PENDING" });
        expect((await to.request.get(billing)).status()).toBe(404);
        const panel = to.getByRole("region", { name: "Serah tugas kes latihan" });
        await panel.getByLabel("Daerah serah tugas").selectOption(targetDistrict);
        const transfer = panel.getByRole("article").filter({
          has: to.getByRole("heading", { name: new RegExp(`Versi ${offer.version} · Kes berdaftar`) }),
        });
        await transfer.getByLabel("Sebab keputusan").fill("Terima pindahan sintetik dengan pengasingan daerah.");
        const accepted = to.waitForResponse((response) =>
          response.url().endsWith(`/${offer.id}/decision`) && response.request().method() === "POST");
        await transfer.getByRole("button", { name: "Terima serah tugas" }).click();
        const decision = await accepted;
        expect(decision.status(), await decision.text()).toBe(200);
        expect((await decision.json()).status).toBe("ACCEPTED");
        expect((await from.request.get(billing)).status()).toBe(404);
        const moved = await to.request.get(billing);
        expect(moved.status()).toBe(200);
        expect((await moved.json()).invoice).toEqual(invoice);
        return offer.version;
      }

      const version = await handoff(source, recipient, 0, "SPU", "SPT", "ppsk-spt");
      await handoff(recipient, source, version, "SPT", "SPU", "ppsk");
      return;
    }

    const council = await login("urus-setia");
    await note(
      council,
      caseCard(council),
      "Catatan penerimaan BKT latihan",
      "BKT latihan disahkan melalui pelayar.",
    );
    const pic = await login("pic-spu");
    await expectPicReferralReady(pic);
    const review = caseCard(pic, true);
    await act(
      pic,
      review.getByRole("button", { name: "Rujuk Perancang dan Kejuruteraan" }),
    );
    const planning = await login("perancang");
    const engineering = await login("kejuruteraan");
    for (const [page, comment] of [
      [planning, "Ulasan perancang lengkap."],
      [engineering, "Ulasan kejuruteraan lengkap."],
    ] as const) {
      // Each department opens the latest case version before writing.
      await page.reload();
      const card = caseCard(page);
      await act(
        page,
        card.getByRole("button", { name: "Sahkan penerimaan tugas latihan" }),
      );
      await note(page, card, "Ulasan umum jabatan", comment);
    }
    await pic.reload();
    await note(
      pic,
      review,
      "Sebab pulang ulasan Perancang Bandar",
      "Kemas kini ulasan perancang latihan.",
    );
    await planning.reload();
    await note(
      planning,
      caseCard(planning),
      "Ulasan umum jabatan",
      "Ulasan pindaan perancang lengkap.",
    );
    await pic.reload();
    await note(
      pic,
      review,
      "Ringkasan Kertas Pertimbangan",
      "Kertas latihan disahkan selepas ulasan pindaan.",
    );
    await council.reload();
    const decisions = caseCard(council);
    const decisionButton = decisions.getByRole("button", {
      name: "Rekod keputusan mesyuarat latihan",
    });
    const form = decisions.locator("form").filter({
      has: council.getByRole("button", {
        name: "Rekod keputusan mesyuarat latihan",
      }),
    });
    const outcomes = form.getByRole("combobox");
    await expect(outcomes).toHaveCount(4);
    for (let index = 0; index < 4; index++) {
      await outcomes.nth(index).selectOption(index ? "TOLAK" : "SK");
      await form
        .getByRole("textbox")
        .nth(index)
        .fill("Keputusan mesyuarat sintetik.");
    }
    await act(council, decisionButton);
    const signer = await login("penandatangan");
    await act(
      signer,
      caseCard(signer).getByRole("button", {
        name: "Tandatangan secara simulasi",
      }),
    );
    const ppsk = await login("ppsk");
    const supervisorCase = caseCard(ppsk, true);
    await act(ppsk, supervisorCase.getByRole("button", { name: "Jana invois kedua tiruan" }));
    const settlement = "Simulasi rekonsiliasi kedua";
    const closure = "Tutup permohonan latihan";
    await expect(supervisorCase.getByRole("button", { name: settlement })).toHaveCount(0);
    // The role-specific login allowance is separate from the shared API budget.
    // Keep enough real requests for the final role sessions and decision download.
    await awaitDraftRequestBudget(ppsk.request, 65);
    const finance = await login("kewangan");
    const financeCase = caseCard(finance);
    await act(finance, financeCase.getByRole("button", { name: settlement }));
    await expect(financeCase.getByRole("button", { name: closure })).toHaveCount(0);
    await ppsk.reload();
    await expect(supervisorCase.getByRole("button", { name: closure })).toHaveCount(0);
    const applicant = oracleExtension ? await login("pemohon") : undefined;
    if (applicant) {
      await awaitDraftRequestBudget(ppsk.request, 50);
      const reason = "Pelarasan kewangan sintetik untuk penerimaan Oracle.";
      const adjustment = { requestId: randomUUID(), stage: 2, kind: "REFUND", amountSen: 1234, reason };
      const draft = draftPath.split("/")[3];
      await workflowPost(applicant, `${apiRoot}/drafts/${draft}/financial-adjustments`, adjustment);
      await workflowPost(finance, reviewRoute + "/financial-adjustments", {
        action: "REVIEW", requestId: adjustment.requestId, reason,
      });
      const reversed = await workflowPost(ppsk, reviewRoute + "/financial-adjustments", {
        action: "APPROVE", requestId: adjustment.requestId, reason,
      });
      expect(reversed.balances).toContainEqual(expect.objectContaining({ stage: 2, reversedSen: 1234, fullyReversed: true }));
      const recollection = { recollectionId: randomUUID(), stage: 2, amountSen: 100, reason };
      await workflowPost(ppsk, reviewRoute + "/financial-recollections", { action: "ISSUE", ...recollection });
      const recollected = await workflowPost(finance, reviewRoute + "/financial-recollections", {
        action: "SETTLE", recollectionId: recollection.recollectionId,
      });
      expect(recollected.recollections).toContainEqual(expect.objectContaining({ recollectionId: recollection.recollectionId, status: "SETTLED" }));

      const proposed = await workflowPost(ppsk, reviewRoute + "/financial-waivers", { action: "PROPOSE", stage: 2, reason });
      const { waiverId } = proposed.waivers.find(({ status }: { status: string }) => status === "PROPOSED");
      await workflowPost(finance, reviewRoute + "/financial-waivers", { action: "REVIEW", waiverId, reason });
      await workflowPost(finance, reviewRoute + "/financial-waivers", { action: "APPROVE", waiverId, reason }, 403);
      const senior = await login("kewangan-kanan");
      const waiverCard = senior.getByRole("article", { name: `Tugasan WAIVER ${submissionId}` });
      await waiverCard.getByText("Permintaan dan penyata pelarasan latihan", { exact: true }).click();
      await waiverCard.getByLabel("Alasan keputusan pengecualian").fill(reason);
      const allowed = senior.waitForResponse((response) =>
        response.url().endsWith("/financial-waivers") && response.request().method() === "POST");
      await waiverCard.getByRole("button", { name: "Luluskan pengecualian" }).click();
      const approval = await allowed;
      expect(approval.status(), await approval.text()).toBe(200);
      expect((await approval.json()).waivers).toContainEqual(expect.objectContaining({
        waiverId, status: "APPROVED", amountSen: 1134,
      }));
    }
    const records = await login("rekod");
    const recordsCase = caseCard(records);
    await act(records, recordsCase.getByRole("button", { name: closure }));
    await expect(recordsCase.getByText("Ditutup dalam simulasi")).toBeVisible();
    const owner = applicant ?? await login("pemohon");
    await owner.goto(draftPath);
    const download = owner.waitForEvent("download");
    await owner.getByRole("link", { name: "PDF induk LATIHAN v1" }).click();
    expect((await download).suggestedFilename()).toBe(
      "staylink-latihan-v1.pdf",
    );
    if (oracleExtension) {
      await awaitDraftRequestBudget(records.request, 32);
      const archive = `${apiRoot}/completion/${submissionId}/records`;
      const state = await ppsk.request.get(archive).then((response) => response.json());
      const reason = "Semakan semula rekod sintetik melalui pelayar Oracle.";
      const requested = await workflowPost(ppsk, archive, { version: state.version, action: "REQUEST_REOPEN", reason });
      const approval = { version: requested.version, action: "APPROVE_REOPEN", reason };
      await workflowPost(ppsk, archive, approval, 403);
      const reopened = await workflowPost(records, archive, approval);
      expect(reopened).toMatchObject({ reopenStatus: "APPROVED", successorDraftId: expect.any(String) });
      const original = await ppsk.request.get(`${apiRoot}/completion/${submissionId}`);
      expect((await original.json()).closed).toBe(true);
    }
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
