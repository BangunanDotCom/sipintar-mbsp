import { test, expect, type Page, type BrowserContext } from "@playwright/test";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { readFile, stat, realpath, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import argon2 from "argon2";
import type { PrismaClient } from "@prisma/client";
import { S3IntegrationStorage } from "./s3-integration-storage";

// No mocks: real PostgreSQL, private filesystem, ClamAV TCP and browser sessions.
let db: PrismaClient;
let draftId: string;
const additionalDraftIds: string[] = [];
let owner: { id: string; email: string };
let pic: { id: string; email: string };
let s3: S3IntegrationStorage | undefined;
let s3Evidence: Record<string, unknown> | undefined;
const password = `Aa1!${randomBytes(24).toString("hex")}`;
const csrfTokens = new WeakMap<Page, string>();
function syntheticPdf(attachment?: string): Buffer {
  const names = attachment
    ? " /Names << /EmbeddedFiles << /Names [(eicar.txt) 5 0 R] >> >>"
    : "";
  const content = "q\nQ\n";
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${names} >>`,
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
  ];
  if (attachment)
    objects.push(
      "<< /Type /Filespec /F (eicar.txt) /EF << /F 6 0 R >> >>",
      `<< /Type /EmbeddedFile /Subtype /text#2Fplain /Length ${Buffer.byteLength(attachment)} >>\nstream\n${attachment}\nendstream`,
    );
  let pdf = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}
const clean = syntheticPdf();

test.beforeAll(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (
    process.env.NODE_ENV !== "test" ||
    !url ||
    url !== process.env.DATABASE_URL
  )
    throw new Error(
      "Explicit matching isolated test database configuration required.",
    );
  const parsed = new URL(url);
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    !parsed.pathname.endsWith("_test") ||
    !["localhost", "127.0.0.1"].includes(parsed.hostname)
  )
    throw new Error(
      "Only disposable loopback PostgreSQL _test databases are permitted.",
    );
  if (process.env.STAYLINK_CLAMAV_ENABLED !== "true")
    throw new Error("Real ClamAV must be configured.");
  if (process.env.STAYLINK_DOCUMENT_STORE === "local") {
    const root = process.env.STAYLINK_LOCAL_DOCUMENT_ROOT;
    if (
      !root ||
      (await realpath(root)) !== resolve(root) ||
      ((await stat(root)).mode & 0o077) !== 0
    )
      throw new Error(
        "Canonical private quarantine directory with mode 0700 required.",
      );
  } else if (process.env.STAYLINK_DOCUMENT_STORE === "s3") {
    s3 = new S3IntegrationStorage();
    s3Evidence = {
      ...(await s3.preflight()),
      ...(await s3.assertPrefixBoundary()),
    };
  } else throw new Error("Explicit real local or S3 test storage required.");
  ({ db } = await import("../../apps/api/src/core"));
  const actual = await db.$queryRaw<
    Array<{ name: string }>
  >`SELECT current_database()::text AS name`;
  expect(actual[0].name).toBe(decodeURIComponent(parsed.pathname.slice(1)));
  const { seed } = await import("../../prisma/seed");
  await seed(); // Only after the disposable database and connection are checked.
  const { protectIdentification } = await import("../../apps/api/src/identity");
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  owner = await db.user.create({
    data: {
      ...protectIdentification(`TEST${randomBytes(8).toString("hex")}`),
      name: "DATA UJIAN Pemohon Dokumen",
      email: `documents-${randomUUID()}@example.test`,
      phone: "0000000000",
      passwordHash,
      emailVerified: true,
      roles: {
        create: {
          roleId: "PEMOHON",
          reference: "Disposable integration fixture",
        },
      },
    },
  });
  pic = await db.user.create({
    data: {
      name: "DATA UJIAN PIC Dokumen",
      email: `pic-${randomUUID()}@example.test`,
      phone: "0000000000",
      passwordHash,
      kind: "OFFICER",
      emailVerified: true,
      roles: {
        create: {
          roleId: "PIC_KAWASAN",
          districtId: "SPT",
          reference: "Disposable integration fixture",
        },
      },
    },
  });
  const snapshot = {
    userId: owner.id,
    name: "DATA UJIAN Pemohon Dokumen",
    email: owner.email,
  };
  const draft = await db.applicationDraft.create({
    data: {
      capacity: "INDIVIDUAL",
      initiatedByUserId: owner.id,
      officialApplicantUserId: owner.id,
      initiatorSnapshot: snapshot,
      applicantSnapshot: snapshot,
      premises: {
        create: {
          address: "DATA UJIAN sahaja",
          postcode: "13000",
          lotNumber: "TEST-01",
          locality: "DATA UJIAN",
          districtId: "SPT",
          latitude: 5.38,
          longitude: 100.42,
          locationSource: "USER_PIN",
          buildingType: "DATA UJIAN",
          currentUse: "DATA UJIAN",
          involvedFloors: 1,
          accommodationUnits: 1,
          totalRooms: 1,
          floorAreaSqm: 40,
          proposedWorkers: 1,
          certificateType: "NOT_APPLICABLE",
        },
      },
    },
  });
  draftId = draft.id;
});
test.afterAll(async ({ browserName: _browserName }, testInfo) => {
  try {
    if (s3) {
      try {
        if (db && draftId) {
          const documents = await db.applicationDocument.findMany({
            where: { draftId: { in: [draftId, ...additionalDraftIds] } },
            select: { storageKey: true, draftId: true },
          });
          for (const doc of documents) await s3.track(doc.storageKey, doc.draftId);
        }
      } finally {
        await testInfo.attach("synthetic-s3-cleanup-manifest", {
          contentType: "application/json",
          body: Buffer.from(JSON.stringify(s3.manifest(), null, 2)),
        });
        await s3.cleanup();
      }
    }
  } finally {
    await db?.$disconnect();
  }
});

async function login(page: Page, email: string) {
  page.on("response", async (response) => {
    if (response.ok() && /\/api\/auth\/(?:me|login)$/.test(response.url())) {
      const body = await response.json();
      if (typeof body.csrf === "string") csrfTokens.set(page, body.csrf);
    }
  });
  await page.goto("/log-masuk");
  await page.getByLabel("E-mel", { exact: true }).fill(email);
  await page.getByLabel("Kata laluan", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Log Masuk", exact: true }).click();
}
async function mutate(page: Page, path: string, body: unknown) {
  // Use the token actually issued to this browser; do not rotate it outside the UI.
  const csrf = csrfTokens.get(page);
  expect(csrf).toBeTruthy();
  return page.evaluate(
    async ({ path, body, csrf }) => {
      const response = await fetch(`/api${path}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRF-Token": csrf!,
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    },
    { path, body, csrf },
  );
}
async function upload(
  page: Page,
  bytes: Buffer,
  fileName: string,
  category = "premises_plan",
) {
  const table = page.getByRole("table").filter({
    has: page.getByRole("columnheader", {
      name: "Rekod sistem",
      exact: true,
    }),
  });
  const label =
    category === "premises_plan"
      ? "Pelan lokasi dan premis"
      : "Bukti pemilikan atau kebenaran penggunaan premis";
  const row = table
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: label, exact: true }) });
  await row.locator('input[type="file"]').setInputFiles({
    name: fileName,
    mimeType: "application/pdf",
    buffer: bytes,
  });
  // Replacement is now explicit; adding another attachment is the UI default.
  const action = row.getByRole("combobox");
  if (await action.locator("option").count() > 1) await action.selectOption({ index: 1 });
  const response = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname.endsWith(`/documents/${category}`) &&
      r.request().method() === "POST",
  );
  await row.getByRole("button", { name: /Muat naik/ }).click();
  const received = await response;
  expect(received.status(), await received.text()).toBe(201);
  const document = await received.json();
  expect(document.storageKey).toBeUndefined();
  expect(document.sha256).toBeUndefined();
  await expect(row).toContainText(fileName);
  return document as { id: string; version: number; draftId: string };
}
const filePath = (documentId: string) =>
  `/api/officer/application-drafts/${draftId}/documents/${documentId}/file`;
const decisionPath = (documentId: string) =>
  `/officer/application-drafts/${draftId}/documents/${documentId}/verify`;

test("real upload quarantine scan and officer browser review with safety regressions", async ({
  browser,
}, testInfo) => {
  const { configuredMalwareScanner } =
    await import("../../apps/api/src/malware-scanner-config");
  const { runConfiguredDocumentScanBatch } =
    await import("../../apps/api/src/document-scan-runner");
  const { totp } = await import("../../apps/api/src/auth");
  const scanner = configuredMalwareScanner();
  // Standard harmless antivirus test marker, generated only in the disposable test.
  const marker = [
    "X5O!P%@AP[4\\PZX54(P^)7CC)7}$",
    "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
  ].join("");
  expect((await scanner.scan(Buffer.from(marker))).status).toBe("INFECTED");
  expect((await scanner.scan(clean)).status).toBe("CLEAN");
  const contexts: BrowserContext[] = [];
  try {
    const applicantContext = await browser.newContext({
      baseURL: "http://localhost:5173",
    });
    contexts.push(applicantContext);
    const officerContext = await browser.newContext({
      baseURL: "http://localhost:5173",
    });
    contexts.push(officerContext);
    const guest = await browser.newContext({
      baseURL: "http://localhost:5173",
    });
    contexts.push(guest);
    const applicant = await applicantContext.newPage();
    const officer = await officerContext.newPage();
    const errors: string[] = [];
    applicant.on("pageerror", (error) => errors.push(error.message));
    officer.on("pageerror", (error) => errors.push(error.message));
    await login(applicant, owner.email);
    await applicant
      .getByLabel("Peranan aktif", { exact: true })
      .selectOption("PEMOHON");
    await applicant.goto(`/permohonan/draf/${draftId}/semakan`);
    await expect(
      applicant.getByRole("heading", { name: "Dokumen sokongan permohonan" }),
    ).toBeVisible();
    await login(officer, pic.email);
    await expect(
      officer.getByRole("heading", { name: "Pengesahan dua faktor" }),
    ).toBeVisible();
    expect(
      (
        await officerContext.request.get("/api/officer/application-documents")
      ).status(),
    ).toBe(403);
    await officer.getByRole("button", { name: "Daftar MFA" }).click();
    const secret = await officer.locator("code").textContent();
    expect(secret).toBeTruthy();
    await officer
      .getByLabel("Kod pengesah 6 digit")
      .fill(totp(secret!).generate());
    await officer.getByRole("button", { name: "Sahkan MFA" }).click();
    await officer
      .getByRole("button", { name: "Saya telah menyimpan kod" })
      .click();
    await officer
      .getByLabel("Peranan aktif", { exact: true })
      .selectOption("PIC_KAWASAN");
    await officer
      .getByRole("button", { name: "Dokumen permohonan", exact: true })
      .click();

    const first = await upload(applicant, clean, "synthetic-clean-v1.pdf");
    let record = await db.applicationDocument.findUniqueOrThrow({
      where: { id: first.id },
    });
    expect(record.scanStatus).toBe("PENDING");
    expect(record.verificationStatus).toBe("UNVERIFIED");
    const { configuredDocumentStore } =
      await import("../../apps/api/src/document-store-config");
    expect(
      createHash("sha256")
        .update(
          await configuredDocumentStore().readQuarantined(record.storageKey),
        )
        .digest("hex"),
    ).toBe(record.sha256);
    expect((await guest.request.get(filePath(first.id))).status()).toBe(401);
    if (s3) {
      s3Evidence = {
        ...s3Evidence,
        ...(await s3.observe(record.storageKey, draftId, clean.length)),
      };
    } else {
      const location = join(
        process.env.STAYLINK_LOCAL_DOCUMENT_ROOT!,
        ...record.storageKey.split("/"),
      );
      expect((await stat(location)).mode & 0o077).toBe(0);
      const directFile = await guest.request.get(`/@fs${location}`);
      expect(directFile.status()).not.toBe(200);
      expect(await directFile.body()).not.toEqual(clean);
    }
    expect(
      (await applicantContext.request.get(filePath(first.id))).status(),
    ).toBe(403);
    expect(
      (await guest.request.get(`/${record.storageKey}`)).headers()[
        "content-type"
      ],
    ).not.toContain("application/pdf");
    expect(
      (await officerContext.request.get(filePath(first.id))).status(),
    ).toBe(404);
    expect(
      (
        await mutate(officer, decisionPath(first.id), {
          version: 1,
          draftVersion: 1,
          decision: "VERIFIED",
          reason: "Synthetic premature review",
        })
      ).status,
    ).toBe(409);

    const scan = await runConfiguredDocumentScanBatch(db);
    expect(scan.clean).toBe(1);
    expect(scan.failed).toBe(0);
    record = await db.applicationDocument.findUniqueOrThrow({
      where: { id: first.id },
    });
    expect(record.scanStatus).toBe("CLEAN");
    expect(record.verificationStatus).toBe("UNVERIFIED");
    await officer
      .getByRole("button", { name: "Muat semula senarai", exact: true })
      .click();
    let card = officer
      .getByRole("article")
      .filter({ hasText: "synthetic-clean-v1.pdf" });
    await expect(card).toBeVisible();
    const downloadPromise = officer.waitForEvent("download");
    await card.getByRole("link", { name: "Muat turun untuk semakan" }).click();
    const download = await downloadPromise;
    expect(await download.failure()).toBeNull();
    expect(await readFile((await download.path())!)).toEqual(clean);
    await card.getByRole("combobox").selectOption("VERIFIED");
    await card
      .getByLabel("Catatan semakan")
      .fill("DATA UJIAN: fail dan butiran telah disemak pegawai.");
    await card.getByRole("button", { name: "Rekod keputusan" }).click();
    await expect(officer.getByRole("status")).toContainText(
      "Keputusan pegawai direkodkan",
    );
    await expect
      .poll(
        async () =>
          (
            await db.applicationDocument.findUniqueOrThrow({
              where: { id: first.id },
            })
          ).verificationStatus,
      )
      .toBe("VERIFIED");
    await applicant
      .getByRole("button", { name: "Semak semula senarai dokumen" })
      .click();
    const firstRow = applicant.getByRole("row").filter({
      has: applicant.getByRole("rowheader", {
        name: "Pelan lokasi dan premis",
        exact: true,
      }),
    });
    await expect(firstRow).toContainText("Disahkan pegawai");
    await applicant.screenshot({
      path: testInfo.outputPath("applicant-verified.png"),
      fullPage: true,
    });

    const second = await upload(applicant, clean, "synthetic-clean-v2.pdf");
    expect(second.version).toBe(2);
    expect(
      (
        await db.applicationDocument.findUniqueOrThrow({
          where: { id: first.id },
        })
      ).supersededAt,
    ).not.toBeNull();
    expect(
      (
        await db.applicationDocument.findUniqueOrThrow({
          where: { id: second.id },
        })
      ).verificationStatus,
    ).toBe("UNVERIFIED");
    expect(
      (await officerContext.request.get(filePath(first.id))).status(),
    ).toBe(404);
    expect(
      (
        await mutate(officer, decisionPath(first.id), {
          version: 1,
          draftVersion: 1,
          decision: "VERIFIED",
          reason: "Synthetic obsolete review",
        })
      ).status,
    ).toBe(409);
    expect((await runConfiguredDocumentScanBatch(db)).clean).toBe(1);
    await officer
      .getByRole("button", { name: "Muat semula senarai", exact: true })
      .click();
    card = officer
      .getByRole("article")
      .filter({ hasText: "synthetic-clean-v2.pdf" });
    await expect(card).toBeVisible();
    await card.getByRole("combobox").selectOption("REJECTED");
    await card
      .getByLabel("Catatan semakan")
      .fill("DATA UJIAN: pembetulan dokumen diperlukan.");
    await card.getByRole("button", { name: "Rekod keputusan" }).click();
    await expect
      .poll(
        async () =>
          (
            await db.applicationDocument.findUniqueOrThrow({
              where: { id: second.id },
            })
          ).verificationStatus,
      )
      .toBe("REJECTED");

    // Tampering must fail the integrity check before the actual scanner can approve it.
    const tampered = await upload(
      applicant,
      clean,
      "synthetic-tampered.pdf",
      "ownership_or_tenancy",
    );
    const tamperedRecord = await db.applicationDocument.findUniqueOrThrow({
      where: { id: tampered.id },
    });
    if (s3) {
      await s3.track(tamperedRecord.storageKey, draftId);
      await s3.tamper(tamperedRecord.storageKey);
    } else
      await writeFile(
        join(
          process.env.STAYLINK_LOCAL_DOCUMENT_ROOT!,
          ...tamperedRecord.storageKey.split("/"),
        ),
        Buffer.from("tampered synthetic content"),
      );
    expect((await runConfiguredDocumentScanBatch(db)).failed).toBe(1);
    expect(
      (await officerContext.request.get(filePath(tampered.id))).status(),
    ).toBe(404);
    expect(
      (
        await mutate(officer, decisionPath(tampered.id), {
          version: 1,
          draftVersion: 1,
          decision: "VERIFIED",
          reason: "Synthetic tampered review",
        })
      ).status,
    ).toBe(409);

    // Preserve the canonical EICAR bytes as an actual PDF attachment. Prepending
    // a PDF header/comment to EICAR changes the file and is not a valid test fixture.
    const infectedBytes = syntheticPdf(marker);
    expect((await scanner.scan(infectedBytes)).status).toBe("INFECTED");
    const infected = await upload(
      applicant,
      infectedBytes,
      "synthetic-antivirus-test.pdf",
    );
    expect((await runConfiguredDocumentScanBatch(db)).infected).toBe(1);
    expect(
      (
        await db.applicationDocument.findUniqueOrThrow({
          where: { id: infected.id },
        })
      ).scanStatus,
    ).toBe("INFECTED");
    expect(
      (await officerContext.request.get(filePath(infected.id))).status(),
    ).toBe(404);
    expect(
      (
        await mutate(officer, decisionPath(infected.id), {
          version: 3,
          draftVersion: 1,
          decision: "VERIFIED",
          reason: "Synthetic infected review",
        })
      ).status,
    ).toBe(409);
    await applicant
      .getByRole("button", { name: "Semak semula senarai dokumen" })
      .click();
    await expect(firstRow).toContainText("Tidak selamat / imbasan gagal");
    await applicant.screenshot({
      path: testInfo.outputPath("applicant-quarantined.png"),
      fullPage: true,
    });
    await officer
      .getByRole("button", { name: "Muat semula senarai", exact: true })
      .click();
    await expect(officer.getByRole("article")).toHaveCount(0);
    await officer.screenshot({
      path: testInfo.outputPath("officer-review-complete.png"),
      fullPage: true,
    });
    const audits = await db.auditLog.findMany({
      where: {
        target: { in: [first.id, second.id, infected.id, tampered.id] },
      },
      select: { action: true, actorId: true, target: true, metadata: true },
    });
    expect(
      audits.filter((a) => a.action === "APPLICATION_DOCUMENT_UPLOADED"),
    ).toHaveLength(4);
    expect(
      audits.filter((a) => a.action === "APPLICATION_DOCUMENT_REVIEWED"),
    ).toHaveLength(2);
    expect(
      audits.some(
        (a) =>
          a.action === "APPLICATION_DOCUMENT_DOWNLOADED" &&
          a.actorId === pic.id,
      ),
    ).toBe(true);
    expect(
      (await db.applicationDraft.findUniqueOrThrow({ where: { id: draftId } }))
        .status,
    ).toBe("DRAFT");
    expect(errors).toEqual([]);
    await testInfo.attach("integration-summary", {
      contentType: "application/json",
      body: Buffer.from(
        JSON.stringify(
          {
            database: "isolated PostgreSQL _test",
            storage: s3
              ? "real AWS S3 test bucket"
              : "real private filesystem (0700/0600)",
            s3Evidence,
            scanner: "real ClamAV TCP with EICAR detection",
            verified: first.id,
            rejected: second.id,
            infected: infected.id,
            tampered: tampered.id,
            auditEvents: audits.length,
            browserErrors: errors,
            officialSubmission: false,
          },
          null,
          2,
        ),
      ),
    });
  } finally {
    await Promise.all(
      contexts.map((context) => context.close().catch(() => undefined)),
    );
  }
});

// Rehearsal receipts are separate from official application acceptance.
test("multiple attachments and local demo submission persist through reload", async ({ browser }, testInfo) => {
  const { runConfiguredDocumentScanBatch } = await import("../../apps/api/src/document-scan-runner");
  const applicantContext = await browser.newContext({ baseURL: "http://localhost:5173" });
  const page = await applicantContext.newPage();
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  const previous = await db.applicationDraft.findUniqueOrThrow({ where: { id: draftId }, include: { premises: true } });
  const p = previous.premises!;
  const created = await db.applicationDraft.create({ data: {
    capacity: "INDIVIDUAL", initiatedByUserId: owner.id, officialApplicantUserId: owner.id,
    initiatorSnapshot: { userId: owner.id, name: "DATA UJIAN" },
    applicantSnapshot: { userId: owner.id, name: "DATA UJIAN", email: owner.email },
    premises: { create: { address: p.address, postcode: p.postcode, lotNumber: p.lotNumber,
      locality: p.locality, districtId: p.districtId, latitude: p.latitude, longitude: p.longitude,
      locationSource: "USER_PIN", buildingType: p.buildingType, currentUse: p.currentUse,
      involvedFloors: 1, accommodationUnits: 1, totalRooms: 1, floorAreaSqm: 40,
      proposedWorkers: 1, certificateType: "NOT_APPLICABLE" } },
    floors: { create: { floorLabel: "DATA UJIAN Tingkat Bawah", position: 1, rooms: 1, beds: 1,
      workers: 1, areaSqm: 40, facilities: { toilets: 1, bathrooms: 1, sinks: 1,
        diningTables: 1, diningChairs: 1, fireExtinguishers: 1 } } },
  } });
  additionalDraftIds.push(created.id);
  try {
    await login(page, owner.email);
    await page.getByLabel("Peranan aktif", { exact: true }).selectOption("PEMOHON");
    await page.goto(`/permohonan/draf/${created.id}/semakan`);
    const row = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "Pelan lokasi dan premis", exact: true }) });
    await row.locator('input[type="file"]').setInputFiles([
      { name: "collection-a.pdf", mimeType: "application/pdf", buffer: clean },
      { name: "collection-b.pdf", mimeType: "application/pdf", buffer: clean },
    ]);
    await row.getByRole("button", { name: "Muat naik dokumen", exact: true }).click();
    await expect(row).toContainText("2 fail");
    await expect(row).toContainText("collection-a.pdf");
    await expect(row).toContainText("collection-b.pdf");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0v8AAAAASUVORK5CYII=", "base64");
    for (const [label, name, mimeType, buffer] of [
      ["Pelan susun atur setiap tingkat", "layout.pdf", "application/pdf", clean],
      ["Bukti pemilikan atau kebenaran penggunaan premis", "ownership.pdf", "application/pdf", clean],
      ["Gambar keadaan semasa premis", "photo.png", "image/png", png],
    ] as const) {
      const categoryRow = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: label, exact: true }) });
      await categoryRow.locator('input[type="file"]').setInputFiles({ name, mimeType, buffer });
      await categoryRow.getByRole("button", { name: "Muat naik dokumen", exact: true }).click();
      await expect(categoryRow).toContainText(name);
    }
    const docs = await db.applicationDocument.findMany({ where: { draftId: created.id, supersededAt: null } });
    expect(docs).toHaveLength(5);
    if (s3) for (const doc of docs) await s3.track(doc.storageKey, created.id);
    expect((await mutate(page, `/application-drafts/${created.id}/demo-submission`, { declaration: true })).status).toBe(409);
    await runConfiguredDocumentScanBatch(db);
    await page.getByRole("button", { name: "Semak kelayakan penghantaran demo" }).click();
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Hantar Permohonan (DEMO)", exact: true }).click();
    const section = page.getByRole("region", { name: "Penghantaran demo" });
    await expect(section).toContainText("Permohonan diterima untuk demo");
    const reference = await section.locator("strong").textContent();
    expect(reference).toMatch(/^DEMO-/);
    await page.reload();
    await expect(page.getByRole("region", { name: "Penghantaran demo" })).toContainText(reference!);
    const receipt = await db.auditLog.findFirstOrThrow({ where: { target: created.id, action: "APPLICATION_DEMO_SUBMITTED" } });
    expect(receipt.metadata).toMatchObject({ demoOnly: true, officerValidationRequired: true });
    await page.goto("/dashboard");
    const sentList = page.getByRole("region", { name: "Permohonan dihantar untuk demo" });
    await expect(sentList).toContainText(reference!);
    await expect(sentList).toContainText("Menunggu pengesahan pegawai");
    await expect(page.getByRole("region", { name: "Draf permohonan saya" })
      .getByRole("heading", { name: "DATA UJIAN", exact: true })).toHaveCount(0);
    await page.reload();
    await expect(sentList).toContainText(reference!);
    await page.screenshot({ path: testInfo.outputPath("applicant-dashboard-receipt.png"), fullPage: true });
    await page.goto(`/permohonan/draf/${created.id}/semakan`);
    const officerContext = await browser.newContext({ baseURL: "http://localhost:5173", acceptDownloads: true });
    try {
      const officer = await officerContext.newPage();
      await login(officer, pic.email);
      await expect(officer.getByRole("heading", { name: "Pengesahan dua faktor" })).toBeVisible();
      const { decrypt } = await import("../../apps/api/src/core");
      const { totp } = await import("../../apps/api/src/auth");
      const factor = await db.mfaFactor.findUnique({ where: { userId: pic.id } });
      let secret: string;
      if (!factor?.verified) {
        await officer.getByRole("button", { name: "Daftar MFA" }).click();
        secret = (await officer.locator("code").textContent())!;
      } else secret = decrypt(factor.encryptedSecret);
      if (factor && factor.lastStep >= BigInt(Math.floor(Date.now() / 30000)))
        await new Promise(resolve => setTimeout(resolve, 31000));
      await officer.getByLabel("Kod pengesah 6 digit").fill(totp(secret).generate());
      await officer.getByRole("button", { name: "Sahkan MFA" }).click();
      if (!factor?.verified) await officer.getByRole("button", { name: "Saya telah menyimpan kod" }).click();
      await officer.getByLabel("Peranan aktif", { exact: true }).selectOption("PIC_KAWASAN");
      await officer.getByRole("button", { name: "Dokumen permohonan", exact: true }).click();
      for (const name of ["collection-a.pdf", "collection-b.pdf"]) {
        const card = officer.getByRole("article").filter({ hasText: name });
        await expect(card).toBeVisible();
        const downloaded = officer.waitForEvent("download");
        await card.getByRole("link", { name: "Muat turun untuk semakan" }).click();
        const download = await downloaded;
        expect(await readFile((await download.path())!)).toEqual(clean);
        await card.getByRole("combobox").selectOption("VERIFIED");
        await card.getByLabel("Catatan semakan").fill("DATA UJIAN: lampiran berbilang disemak satu persatu.");
        await card.getByRole("button", { name: "Rekod keputusan" }).click();
        await expect(card).toHaveCount(0);
      }
      await page.getByRole("button", { name: "Semak semula senarai dokumen" }).click();
      await expect(row).toContainText("Disahkan pegawai");
    } finally { await officerContext.close(); }
    expect((await db.applicationDraft.findUniqueOrThrow({ where: { id: created.id } })).status).toBe("DRAFT");
    expect(errors).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath("demo-submission-receipt.png"), fullPage: true });
  } finally { await applicantContext.close(); }
});
