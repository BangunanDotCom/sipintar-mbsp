// Supplement the seven synthetic-completion dashboard personas. No login retries.
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { totp } from "../../apps/api/src/auth.js";
const baseURL = "https://localhost:5443";
if (
  process.env.STAYLINK_TEST_KIT !== "true" ||
  process.env.APP_ORIGIN !== baseURL ||
  process.env.STAYLINK_HTTPS_REHEARSAL !== "true" ||
  !(
    (process.env.STAYLINK_ORACLE_LAB_HTTPS === "true" &&
      process.env.STAYLINK_DEMO_HOST !== "true" &&
      process.env.NODE_ENV === "test") ||
    (process.env.STAYLINK_DEMO_HOST === "true" &&
      process.env.NODE_ENV === "development" &&
      /^postgresql:\/\/[^/]+@127\.0\.0\.1:5432\/staylink_issue62_personal_[a-z0-9_]+_test$/.test(
        process.env.DATABASE_URL,
      ) &&
      process.env.DATABASE_URL === process.env.TEST_DATABASE_URL)
  )
)
  throw Error("Loopback synthetic kit only");
const { accounts } = JSON.parse(
  await readFile(process.env.STAYLINK_COMPLETION_KIT_FILE, "utf8"),
);
if (
  accounts.length !== 16 ||
  !accounts.every((a) => a.email.endsWith("@example.test"))
)
  throw Error("Synthetic kit required");
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium",
});
try {
  for (const label of [
    "pemohon",
    "ppsk",
    "wakil",
    "pentadbir",
    "kewangan",
    "rekod",
    "ppsk-spt",
    "kewangan-kanan",
    "pengarah",
  ]) {
    const a = accounts.find((x) => x.label === label);
    const ctx = await browser.newContext({ baseURL, ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    const result = { label };
    try {
      await page.goto("/log-masuk");
      await page.getByLabel(/E-mel/i).fill(a.email);
      await page.getByLabel(/^Kata laluan$/i).fill(a.password);
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) =>
            r.url() === baseURL + "/api/auth/login" &&
            r.request().method() === "POST",
        ),
        page.getByRole("button", { name: /^Log masuk$/i }).click(),
      ]);
      result.login = response.status();
      if (result.login !== 200) throw Error();
      const headers = {
        Origin: baseURL,
        "X-CSRF-Token": (await response.json()).csrf,
      };
      if (a.mfaSecretBase32) {
        result.mfa = (
          await page.request.post("/api/auth/mfa/verify", {
            headers,
            data: { code: totp(a.mfaSecretBase32).generate() },
          })
        ).status();
        if (result.mfa !== 200) throw Error();
      }
      result.role = (
        await page.request.post("/api/auth/role", {
          headers,
          data: { roleId: a.role },
        })
      ).status();
      if (result.role !== 200) throw Error();
      result.dashboard = (await page.request.get("/api/dashboard")).status();
      if (result.dashboard !== 200) throw Error();
      await page.goto("/dashboard");
      await page.getByRole("heading", { name: /^Selamat datang/ }).waitFor();
      result.visible = true;
    } catch {
      process.exitCode = 1;
      result.visible = false;
    } finally {
      console.log(JSON.stringify(result));
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
