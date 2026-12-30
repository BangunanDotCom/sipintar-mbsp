import { URL } from "node:url";
import pg from "pg";
import { demoDatabaseProfile, inspectDemoHost } from "./demo-host-config.mjs";

const identityQuery = `
  SELECT current_database() AS database, session_user AS username,
    inet_server_addr()::text AS address, inet_server_port() AS port,
    current_setting('server_version_num')::int AS version,
    current_setting('listen_addresses') AS listeners,
    current_setting('TimeZone') AS timezone,
    (SELECT source FROM pg_settings WHERE name = 'TimeZone') AS timezone_source,
    pg_get_userbyid(d.datdba) AS owner,
    r.rolcreatedb AS can_create, r.rolsuper AS superuser,
    r.rolcreaterole AS can_create_role, r.rolreplication AS replication,
    r.rolbypassrls AS bypass_rls,
    c.system_identifier::text AS system_id
  FROM pg_database d
  JOIN pg_roles r ON r.rolname = session_user
  CROSS JOIN pg_control_system() c
  WHERE d.datname = current_database()
`;

export function officeConnection(env = process.env, maintenance = false) {
  if (demoDatabaseProfile(env) !== "office-windows") return null;
  const { failures, database } = inspectDemoHost(env, { requireKit: false });
  if (failures.length || !database)
    throw Error("Konfigurasi PostgreSQL demo pejabat ditolak sebelum sambungan.");
  const url = new URL(env.DATABASE_URL);
  if (maintenance) url.pathname = "/postgres";
  return { url, database: maintenance ? "postgres" : database, systemId: env.STAYLINK_OFFICE_PG_SYSTEM_ID };
}

async function verifyIdentity(client, connection, maintenance) {
  let row;
  try {
    ({ rows: [row] } = await client.query(identityQuery));
  } catch {
    throw Error("Identiti PostgreSQL demo pejabat tidak dapat disahkan.");
  }
  if (!row || row.database !== connection.database ||
      row.username !== "staylink_local_demo" || (!maintenance && row.owner !== row.username) ||
      !["127.0.0.1/32", "127.0.0.1"].includes(row.address) ||
      row.port !== 5433 || row.version < 160000 || row.version >= 170000 ||
      row.listeners !== "127.0.0.1" || row.system_id !== connection.systemId ||
      !row.can_create || row.superuser || row.can_create_role || row.replication || row.bypass_rls)
    throw Error("Identiti atau skop pangkalan data PostgreSQL demo pejabat tidak sepadan.");
  // The Prisma driver expects UTC for the wire representation of timestamptz.
  // Reject session/role/database overrides even when they happen to say UTC.
  if (row.timezone !== "UTC" ||
      !["configuration file", "command line"].includes(row.timezone_source))
    throw Error("Sesi PostgreSQL demo pejabat mesti menggunakan UTC daripada konfigurasi kluster.");
}

export async function verifyOfficeDatabase(env = process.env, existingClient) {
  const connection = officeConnection(env);
  if (!connection) return;
  if (existingClient) {
    await verifyIdentity(existingClient, connection, false);
    return;
  }
  await withVerifiedClient(connection, false, async () => {});
}

async function withVerifiedClient(connection, maintenance, act) {
  const client = new pg.Client({ connectionString: connection.url.href, connectionTimeoutMillis: 3000 });
  try {
    try {
      await client.connect();
    } catch {
      throw Error("Sambungan PostgreSQL demo pejabat tidak dapat disahkan.");
    }
    await verifyIdentity(client, connection, maintenance);
    await act(client);
  } finally {
    await client.end();
  }
}

export async function createOfficeDemoDatabase(env = process.env) {
  const maintenance = officeConnection(env, true);
  const target = officeConnection(env);
  if (!maintenance || !target) throw Error("Penciptaan DB memerlukan profil demo pejabat.");
  await withVerifiedClient(maintenance, true, async (client) => {
    // The name has already passed the strict synthetic database pattern.
    await client.query(`CREATE DATABASE "${target.database}" TEMPLATE template1`);
  });
  await withVerifiedClient(target, false, async (client) => {
    const { rows: [row] } = await client.query(`
      SELECT NOT EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      ) AS empty
    `);
    if (!row?.empty) throw Error("Templat pangkalan data demo pejabat tidak kosong.");
  });
}
