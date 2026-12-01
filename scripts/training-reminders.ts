import "dotenv/config";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import nodemailer from "nodemailer";
import { syntheticPortalDatabase } from "../apps/api/src/synthetic-portal-gate.js";
import {
  deliverTrainingReminders,
  scheduleTrainingReminders,
  trainingRemindersEnabled,
} from "../apps/api/src/training-reminders.js";

async function main() {
  const database = syntheticPortalDatabase();
  const workerUrl = process.env.STAYLINK_TRAINING_OUTBOX_DATABASE_URL;
  if (
    !database || !workerUrl || !trainingRemindersEnabled() ||
    process.env.SMTP_HOST !== "127.0.0.1" ||
    process.env.SMTP_PORT !== "1025" ||
    process.env.SMTP_PRODUCTION_ENABLED !== "false" ||
    process.env.SMTP_SECURE === "true" ||
    process.env.SMTP_USER || process.env.SMTP_PASSWORD
  )
    throw Error("Peringatan memerlukan login worker berasingan dan Mailpit loopback.");
  const primary = new URL(process.env.DATABASE_URL!);
  const worker = new URL(workerUrl);
  if (
    worker.protocol !== "postgresql:" || worker.hostname !== "127.0.0.1" ||
    worker.pathname !== "/" + database || worker.port !== "5432" ||
    !worker.username || !worker.password || worker.search || worker.hash ||
    decodeURIComponent(worker.username) === decodeURIComponent(primary.username)
  )
    throw Error("Login worker perlu berasingan pada DB latihan loopback yang sama.");

  const connection = new PrismaClient({ adapter: new PrismaPg({ connectionString: workerUrl }) });
  try {
    const [scope] = await connection.$queryRaw<{ name: string; forbidden: boolean }[]>`
      SELECT current_database()::text AS name,
        (has_column_privilege('public.delegation_documents','content','SELECT')
          OR has_column_privilege('public.users','passwordHash','SELECT')
          OR has_column_privilege('public.synthetic_submissions','snapshot','SELECT')
          OR has_column_privilege('public.audit_logs','metadata','SELECT')
          OR has_table_privilege('public.audit_logs','INSERT')
          OR has_schema_privilege('public','CREATE')
          OR has_database_privilege(current_database(),'CREATE')
          OR has_database_privilege(current_database(),'TEMPORARY')
          OR EXISTS(SELECT 1 FROM pg_auth_members WHERE member=(
                      SELECT oid FROM pg_roles WHERE rolname=current_user))
          OR EXISTS(SELECT 1 FROM pg_roles WHERE rolname=current_user
                    AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls))) AS forbidden
    `;
    if (!scope || scope.name !== database || scope.forbidden)
      throw Error("Hak worker PostgreSQL di luar profil skop.");
    const transport = nodemailer.createTransport({
      host: "127.0.0.1", port: 1025, secure: false, ignoreTLS: true,
      connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 10000,
    });
    try {
      const queued = await scheduleTrainingReminders(connection);
      await deliverTrainingReminders(async (email) => {
        await transport.sendMail({ from: "STAYLink LATIHAN <noreply@example.test>", ...email });
      }, connection);
      await connection.$executeRaw`SELECT public.staylink_outbox_record_run(${queued}::integer)`;
      console.log(`Peringatan baharu: ${queued}.`);
    } catch (error) {
      await connection.$executeRaw`SELECT public.staylink_outbox_record_run(NULL::integer)`.catch(() => {});
      throw error;
    } finally {
      transport.close();
    }
  } finally {
    await connection.$disconnect();
  }
}
try {
  await main();
} catch {
  console.error("Pemprosesan peringatan latihan gagal.");
  process.exitCode = 1;
}
