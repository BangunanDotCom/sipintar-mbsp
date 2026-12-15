import "dotenv/config";
import nodemailer from "nodemailer";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { syntheticPortalDatabase } from "../apps/api/src/synthetic-portal-gate.js";
import {
  deliverTrainingReminders,
  scheduleTrainingReminders,
  trainingRemindersEnabled,
} from "../apps/api/src/training-reminders.js";

async function main() {
  const database = syntheticPortalDatabase();
  if (
    !trainingRemindersEnabled() ||
    process.env.SMTP_HOST !== "127.0.0.1" ||
    process.env.SMTP_PORT !== "1025" ||
    process.env.SMTP_PRODUCTION_ENABLED !== "false" ||
    process.env.SMTP_SECURE === "true" ||
    process.env.SMTP_USER ||
    process.env.SMTP_PASSWORD
  )
    throw Error(
      "Peringatan memerlukan PostgreSQL latihan dan Mailpit loopback tanpa kelayakan SMTP.",
    );
  const rawWorkerUrl = process.env.STAYLINK_TRAINING_OUTBOX_DATABASE_URL;
  if (
    !rawWorkerUrl ||
    rawWorkerUrl === process.env.DATABASE_URL ||
    rawWorkerUrl === process.env.TEST_DATABASE_URL
  )
    throw Error("Akaun pangkalan data outbox latihan khusus diperlukan.");
  const workerUrl = new URL(rawWorkerUrl);
  if (
    syntheticPortalDatabase({
      ...process.env,
      DATABASE_URL: rawWorkerUrl,
      TEST_DATABASE_URL: rawWorkerUrl,
    }) !== database ||
    workerUrl.username === new URL(process.env.DATABASE_URL ?? "").username
  )
    throw Error("Pangkalan data atau pengguna outbox latihan tidak sepadan.");
  const worker = new PrismaClient({
    adapter: new PrismaPg({ connectionString: workerUrl.href }),
  });
  const transport = nodemailer.createTransport({
    host: "127.0.0.1",
    port: 1025,
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });
  try {
    const [{ name, scoped }] = await worker.$queryRaw<
      { name: string; scoped: boolean }[]
    >`
      SELECT current_database()::text AS name,
        NOT has_column_privilege(current_user, 'public.synthetic_submissions', 'snapshot', 'SELECT')
        AND NOT has_column_privilege(current_user, 'public.delegation_documents', 'content', 'SELECT')
        AND NOT has_column_privilege(current_user, 'public.bkt_attachments', 'content', 'SELECT')
        AND NOT has_column_privilege(current_user, 'public.audit_logs', 'metadata', 'SELECT,INSERT')
        AND NOT has_column_privilege(current_user, 'public.users', 'passwordHash', 'SELECT')
        -- K15 (from PR #88): no temporary objects, no database or schema DDL,
        -- no role membership to switch into, no elevated role attributes.
        AND NOT has_database_privilege(current_database(), 'CREATE')
        AND NOT has_database_privilege(current_database(), 'TEMPORARY')
        AND NOT has_schema_privilege('public', 'CREATE')
        AND NOT EXISTS (SELECT 1 FROM pg_auth_members
          WHERE member = (SELECT oid FROM pg_roles WHERE rolname = current_user))
        AND NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = current_user
          AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls))
        AS scoped`;
    if (name !== database || !scoped)
      throw Error("Keistimewaan outbox latihan tidak sepadan.");
    try {
      const queued = await scheduleTrainingReminders(worker);
      await deliverTrainingReminders(async (email) => {
        await transport.sendMail({
          from: "STAYLink LATIHAN <noreply@example.test>",
          ...email,
        });
      }, worker);
      await worker.$executeRaw`SELECT public.staylink_outbox_record_run(${queued}::integer)`;
      console.log(
        `Peringatan baharu: ${queued}. Semak status dalam pemantauan latihan.`,
      );
    } catch (error) {
      await worker.$executeRaw`SELECT public.staylink_outbox_record_run(NULL::integer)`;
      throw error;
    }
  } finally {
    transport.close();
    await worker.$disconnect();
  }
}
try {
  await main();
} catch {
  console.error("Pemprosesan peringatan latihan gagal.");
  process.exitCode = 1;
}
