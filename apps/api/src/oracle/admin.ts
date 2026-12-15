import { randomUUID } from "node:crypto";
import type {
  Area,
  AreaAssignment,
  Department,
  District,
  Permission,
  Role,
  TemplateDefinition,
  TemplateVersion,
  UserRoleAssignment,
} from "@prisma/client";
import type { BindParameters, Connection } from "oracledb";
import type {
  AdminRepository,
  Appointment,
  PublicAccount,
} from "../admin-repository.js";
import { fail } from "../auth.js";
import { origin } from "../core.js";
import type {
  StaffMutationOptions,
  StaffOperator,
} from "../staff-mutation-authority.js";
import { trainingStaffingEnabled } from "../training-staffing.js";
import { createOracleAuditRepository } from "./audit.js";
import { issueOracleIdentity } from "./auth.js";
import { createOracleNotificationRepository } from "./notification.js";
import { oracleStaffAuthority } from "./staff-mutation-authority.js";
import { queueOracleStaffAppointment } from "./training-staffing.js";
import { fromOracleBoolean } from "./codecs.js";
import type { OraclePool } from "./pool.js";
import {
  affected,
  clob,
  oracleInList,
  oracleTable,
  queryRows,
  requireRecord,
  timestamp,
} from "./query.js";

type AccountRow = Omit<PublicAccount, "emailVerified"> & {
  emailVerified: number;
};

const userFields = `ID AS "id", NAME AS "name", EMAIL AS "email", PHONE AS "phone", KIND AS "kind",
  STATUS AS "status", EMAIL_VERIFIED AS "emailVerified", IDENTIFICATION_MASKED AS "identificationMasked"`;
const roleFields = `ID AS "id", USER_ID AS "userId", ROLE_ID AS "roleId", DEPARTMENT_ID AS "departmentId", DISTRICT_ID AS "districtId",
  STARTS_AT AS "startsAt", ENDS_AT AS "endsAt", STATUS AS "status", AUTHORIZED_BY AS "authorizedBy", REFERENCE AS "reference", CREATED_AT AS "createdAt", APPOINTMENT_KIND AS "appointmentKind"`;
const assignmentFields = `ID AS "id", AREA_ID AS "areaId", USER_ID AS "userId", STARTS_AT AS "startsAt", ENDS_AT AS "endsAt",
  REASON AS "reason", ASSIGNED_BY AS "assignedBy", CREATED_AT AS "createdAt"`;
const templateFields = `ID AS "id", TEMPLATE_ID AS "templateId", VERSION AS "version", CONTENT AS "content", STATUS AS "status",
  CREATED_BY AS "createdBy", ACTIVATED_BY AS "activatedBy", CREATED_AT AS "createdAt"`;
const current =
  "STARTS_AT<=SYSTIMESTAMP AND (ENDS_AT IS NULL OR ENDS_AT>SYSTIMESTAMP)";
const decode = (row: AccountRow): PublicAccount => ({
  ...row,
  emailVerified: fromOracleBoolean(row.emailVerified),
});

async function first<T>(
  connection: Connection,
  sql: string,
  binds: BindParameters,
) {
  return requireRecord((await queryRows<T>(connection, sql, binds))[0]);
}

export function createOracleAdmin(pool: OraclePool): AdminRepository {
  const users = oracleTable(pool, "STL_USERS");
  const sessions = oracleTable(pool, "STL_SESSIONS");
  const identities = oracleTable(pool, "STL_AUTHENTICATION_IDENTITIES");
  const roles = oracleTable(pool, "STL_ROLES");
  const permissions = oracleTable(pool, "STL_PERMISSIONS");
  const appointments = oracleTable(pool, "STL_USER_ROLE_ASSIGNMENTS");
  const departments = oracleTable(pool, "STL_DEPARTMENTS");
  const districts = oracleTable(pool, "STL_DISTRICTS");
  const mfa = oracleTable(pool, "STL_MFA_FACTORS");
  const recovery = oracleTable(pool, "STL_RECOVERY_CODES");
  const areas = oracleTable(pool, "STL_AREAS");
  const areaAssignments = oracleTable(pool, "STL_AREA_ASSIGNMENTS");
  const templates = oracleTable(pool, "STL_TEMPLATE_DEFINITIONS");
  const versions = oracleTable(pool, "STL_TEMPLATE_VERSIONS");
  const audit = createOracleAuditRepository(pool);
  const notice = createOracleNotificationRepository(pool);
  const staffAuthority = oracleStaffAuthority(pool);
  const staffTransaction = <T>(
    operator: StaffOperator,
    permission: string,
    mutate: (connection: Connection) => Promise<T>,
    options?: StaffMutationOptions,
  ) =>
    pool.transaction((connection) =>
      staffAuthority(
        connection,
        operator,
        permission,
        () => mutate(connection),
        options,
      ),
    );
  const lock = (connection: Connection, table: string, id: string) =>
    first(connection, `SELECT ID FROM ${table} WHERE ID=:id FOR UPDATE`, {
      id,
    });
  const readAppointment = (connection: Connection, id: string) =>
    first<UserRoleAssignment>(
      connection,
      `SELECT ${roleFields} FROM ${appointments} WHERE ID=:id`,
      { id },
    );
  const readArea = (connection: Connection, id: string) =>
    first<Area>(
      connection,
      `SELECT ID AS "id", NAME AS "name", DISTRICT_ID AS "districtId" FROM ${areas} WHERE ID=:id`,
      { id },
    );
  const deleteSessions = (connection: Connection, id: string) =>
    connection.execute(`DELETE FROM ${sessions} WHERE USER_ID=:id`, { id });

  async function insertAppointment(
    connection: Connection,
    userId: string,
    data: Appointment,
    appointmentKind = "STANDARD",
  ) {
    const id = randomUUID();
    const { startsAt, endsAt, ...row } = data;
    await connection.execute(
      `INSERT INTO ${appointments}
      (ID,USER_ID,ROLE_ID,DEPARTMENT_ID,DISTRICT_ID,STARTS_AT,ENDS_AT,REFERENCE,AUTHORIZED_BY,APPOINTMENT_KIND)
      VALUES (:id,:userId,:roleId,:departmentId,:districtId,:startsAt,:endsAt,:reference,:authorizedBy,:appointmentKind)`,
      {
        ...row,
        id,
        userId,
        appointmentKind,
        startsAt: timestamp(startsAt),
        endsAt: timestamp(endsAt),
      },
    );
    return readAppointment(connection, id);
  }

  async function activePic(
    connection: Connection,
    userId: string,
    districtId: string,
  ) {
    const [row] = await queryRows(
      connection,
      `SELECT U.ID FROM ${users} U JOIN ${appointments} A ON A.USER_ID=U.ID
      WHERE U.ID=:userId AND U.KIND='OFFICER' AND U.STATUS='ACTIVE' AND A.ROLE_ID='PIC_KAWASAN' AND A.STATUS='ACTIVE'
        AND A.STARTS_AT<=SYSTIMESTAMP AND (A.ENDS_AT IS NULL OR A.ENDS_AT>SYSTIMESTAMP)
        AND (A.DISTRICT_ID IS NULL OR A.DISTRICT_ID=:districtId) AND ROWNUM=1`,
      { userId, districtId },
    );
    return !!row;
  }

  async function version(
    connection: Connection,
    templateId: string,
    content: string,
    createdBy: string,
    number: number,
  ) {
    const id = randomUUID();
    await connection.execute(
      `INSERT INTO ${versions} (ID,TEMPLATE_ID,VERSION,CONTENT,CREATED_BY)
      VALUES (:id,:templateId,:versionNo,:content,:createdBy)`,
      { id, templateId, versionNo: number, content: clob(content), createdBy },
    );
    return first<TemplateVersion>(
      connection,
      `SELECT ${templateFields} FROM ${versions} WHERE ID=:id`,
      { id },
    );
  }

  async function populateRoles<T extends { id: string }>(
    connection: Connection,
    rows: T[],
  ) {
    const result: (T & { roles: UserRoleAssignment[] })[] = [];
    for (const row of rows) {
      const assigned = await queryRows<UserRoleAssignment>(
        connection,
        `SELECT ${roleFields} FROM ${appointments} WHERE USER_ID=:id`,
        { id: row.id },
      );
      result.push({ ...row, roles: assigned });
    }
    return result;
  }

  return {
    staffingEnabled: () => trainingStaffingEnabled("oracle"),
    users: () =>
      pool.transaction(async (connection) => {
        await connection.execute("SET TRANSACTION READ ONLY");
        const rows = await queryRows<AccountRow>(
          connection,
          `SELECT ${userFields} FROM ${users} ORDER BY CREATED_AT DESC,ID FETCH FIRST 100 ROWS ONLY`,
          {},
        );
        return populateRoles(connection, rows.map(decode));
      }),
    roles: () =>
      pool.transaction(async (connection) => {
        await connection.execute("SET TRANSACTION READ ONLY");
        const result = await queryRows<Role>(
          connection,
          `SELECT ID AS "id", LABEL AS "label" FROM ${roles} ORDER BY ID`,
          {},
        );
        const allowed = await queryRows<Permission>(
          connection,
          `SELECT ID AS "id", ROLE_ID AS "roleId", ACTION AS "action" FROM ${permissions} ORDER BY ACTION`,
          {},
        );
        return result.map((row) => ({
          ...row,
          permissions: allowed.filter(
            (permission) => permission.roleId === row.id,
          ),
        }));
      }),
    departments: () =>
      pool.use((connection) =>
        queryRows<Department>(
          connection,
          `SELECT ID AS "id", NAME AS "name" FROM ${departments} ORDER BY ID`,
          {},
        ),
      ),
    departmentExists: (id) =>
      pool.use(
        async (connection) =>
          (
            await queryRows(
              connection,
              `SELECT ID FROM ${departments} WHERE ID=:id`,
              { id },
            )
          ).length === 1,
      ),
    async createOfficer(data, appointment, operator) {
      try {
        const { user, mail } = await staffTransaction(
          operator,
          "users.manage",
          async (connection) => {
            const id = randomUUID();
            await connection.execute(
              `INSERT INTO ${users} (ID,NAME,EMAIL,PHONE,KIND,UPDATED_AT)
            VALUES (:id,:name,:email,:phone,'OFFICER',SYSTIMESTAMP)`,
              { ...data, id },
            );
            await insertAppointment(connection, id, appointment);
            await audit.append(connection, {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "OFFICER_INVITE",
              target: id,
            });
            const user = decode(
              await first<AccountRow>(
                connection,
                `SELECT ${userFields} FROM ${users} WHERE ID=:id`,
                { id },
              ),
            );
            const identity = await issueOracleIdentity(
              connection,
              identities,
              id,
              "OFFICER_INVITE",
            );
            const mail = await notice.queue(
              connection,
              id,
              "INVITATION",
              "Jemputan pegawai STAYLink",
              "Sila aktifkan akaun dan daftar MFA.",
              `${origin}/aktifkan?type=OFFICER_INVITE&token=${identity}`,
            );
            return { user, mail };
          },
        );
        await notice.send(mail);
        return user;
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ORA-00001" &&
          /\bSTL_UK_01_01\b/i.test(error.message)
        )
          fail(409, "Rekod bertindih. Semak maklumat yang dimasukkan.");
        throw error;
      }
    },
    async status(id, status, reason, operator) {
      const mail = await staffTransaction(
        operator,
        "users.manage",
        async (connection) => {
          requireRecord(
            (await affected(
              connection,
              `UPDATE ${users} SET STATUS=:status,UPDATED_AT=SYSTIMESTAMP WHERE ID=:id`,
              { id, status },
            )) || null,
          );
          await deleteSessions(connection, id);
          await audit.append(connection, {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "ACCOUNT_STATUS_CHANGED",
            target: id,
            metadata: { reason },
          });
          return notice.queue(
            connection,
            id,
            "SECURITY",
            "Status akaun berubah",
            `${status}: ${reason}`,
          );
        },
        { targets: [id] },
      );
      await notice.send(mail);
    },
    async resetMfa(userId, reason, operator) {
      const mail = await staffTransaction(
        operator,
        "users.manage",
        async (connection) => {
          await connection.execute(`DELETE FROM ${mfa} WHERE USER_ID=:userId`, {
            userId,
          });
          await connection.execute(
            `DELETE FROM ${recovery} WHERE USER_ID=:userId`,
            { userId },
          );
          await deleteSessions(connection, userId);
          await audit.append(connection, {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "MFA_ADMIN_RESET",
            target: userId,
            metadata: { reason },
          });
          return notice.queue(
            connection,
            userId,
            "SECURITY",
            "MFA ditetapkan semula",
            "Daftar faktor MFA baharu pada login seterusnya.",
          );
        },
        { targets: [userId] },
      );
      await notice.send(mail);
    },
    async assignRole(
      userId,
      data,
      operator,
      { districts, appointmentKind, guard },
    ) {
      const { appointments: assigned, mail } = await staffTransaction(
        operator,
        "roles.manage",
        async (connection) => {
          const user = await first<{ KIND: string; EMAIL: string }>(
            connection,
            `SELECT KIND,EMAIL FROM ${users} WHERE ID=:userId`,
            { userId },
          );
          if (user.KIND !== "OFFICER") fail(400, "Pelantikan pegawai sahaja.");
          if (appointmentKind) {
            const actor = await first<{ EMAIL: string }>(
              connection,
              `SELECT EMAIL FROM ${users} WHERE ID=:id`,
              { id: operator.userId },
            );
            if (
              !trainingStaffingEnabled("oracle") ||
              !user.EMAIL.toLowerCase().endsWith("@example.test") ||
              !actor.EMAIL.toLowerCase().endsWith("@example.test")
            )
              fail(404, "Pelantikan latihan tidak tersedia.");
          }
          const assigned = [];
          for (const districtId of districts) {
            if (guard) {
              const duplicate = await queryRows(
                connection,
                `SELECT ID FROM ${appointments}
                WHERE USER_ID=:userId AND ROLE_ID=:role AND STATUS='ACTIVE'
                  AND (ENDS_AT IS NULL OR ENDS_AT>:startsAt)
                  AND (:endsAt IS NULL OR STARTS_AT<:endsAt)
                  AND (:district IS NULL OR DISTRICT_ID IS NULL OR DISTRICT_ID=:district) AND ROWNUM=1`,
                {
                  userId,
                  role: data.roleId,
                  startsAt: timestamp(data.startsAt),
                  endsAt: timestamp(data.endsAt),
                  district: districtId,
                },
              );
              if (duplicate.length)
                fail(409, "Pelantikan latihan bertindih dalam skop yang sama.");
            }
            const appointment = await insertAppointment(
              connection,
              userId,
              { ...data, districtId },
              appointmentKind,
            );
            assigned.push(appointment);
            await audit.append(connection, {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "ROLE_ASSIGNED",
              target: appointment.id,
              metadata: {
                districtId,
                appointmentKind: appointment.appointmentKind,
              },
            });
            if (appointmentKind)
              await queueOracleStaffAppointment(
                pool,
                connection,
                appointment,
                "START",
              );
          }
          const mail = appointmentKind
            ? null
            : await notice.queue(
                connection,
                userId,
                "ROLE",
                "Pelantikan peranan",
                `Peranan ${data.roleId} ditambah.`,
              );
          return { appointments: assigned, mail };
        },
        { targets: [userId] },
      );
      if (mail) await notice.send(mail);
      return assigned;
    },
    appointment: (id) =>
      pool.use((connection) => readAppointment(connection, id)),
    async revoke(appointment, operator) {
      const { id, userId, roleId } = appointment;
      const mail = await staffTransaction(
        operator,
        "roles.manage",
        async (connection) => {
          const count = await affected(
            connection,
            `UPDATE ${appointments} SET STATUS='REVOKED',ENDS_AT=SYSTIMESTAMP
         WHERE ID=:id AND USER_ID=:userId AND STATUS<>'REVOKED'`,
            { id, userId },
          );
          if (!count) return null;
          await deleteSessions(connection, userId);
          await audit.append(connection, {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "ROLE_REVOKED",
            target: id,
          });
          if (appointment.appointmentKind !== "STANDARD") {
            await queueOracleStaffAppointment(
              pool,
              connection,
              appointment,
              "REVOKE",
            );
            return null;
          }
          return notice.queue(
            connection,
            userId,
            "ROLE",
            "Pelantikan ditamatkan",
            `Peranan ${roleId} ditamatkan.`,
          );
        },
        { targets: [userId] },
      );
      if (mail) await notice.send(mail);
    },
    areas: (filter) =>
      pool.transaction(async (connection) => {
        await connection.execute("SET TRANSACTION READ ONLY");
        const eligible = filter
          ? oracleInList("R.DISTRICT_ID", filter, "IN")
          : { sql: "1=1", binds: {} };
        const rows = await queryRows<Area & { districtName: string }>(
          connection,
          `SELECT R.ID AS "id", R.NAME AS "name", R.DISTRICT_ID AS "districtId", D.NAME AS "districtName"
          FROM ${areas} R JOIN ${districts} D ON D.ID=R.DISTRICT_ID WHERE ${eligible.sql} ORDER BY R.ID`,
          eligible.binds,
        );
        const output: (Area & {
          district: District;
          assignments: AreaAssignment[];
        })[] = [];
        for (const { districtName, ...area } of rows) {
          const assigned = await queryRows<AreaAssignment>(
            connection,
            `SELECT ${assignmentFields} FROM ${areaAssignments} WHERE AREA_ID=:id ORDER BY CREATED_AT DESC, ID`,
            { id: area.id },
          );
          output.push({
            ...area,
            district: { id: area.districtId, name: districtName },
            assignments: assigned,
          });
        }
        return output;
      }),
    officers: () =>
      pool.transaction(async (connection) => {
        await connection.execute("SET TRANSACTION READ ONLY");
        const rows = await queryRows<{ id: string; name: string }>(
          connection,
          `SELECT ID AS "id", NAME AS "name" FROM ${users} WHERE KIND='OFFICER' AND STATUS='ACTIVE'`,
          {},
        );
        return populateRoles(connection, rows);
      }),
    newArea: async (data, operator) => {
      try {
        return await staffTransaction(
          operator,
          "areas.write",
          async (connection) => {
            const id = randomUUID();
            await connection.execute(
              `INSERT INTO ${areas} (ID,NAME,DISTRICT_ID) VALUES (:id,:name,:districtId)`,
              { ...data, id },
            );
            await audit.append(connection, {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "AREA_CREATED",
              target: id,
            });
            return { ...data, id };
          },
          { district: data.districtId },
        );
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ORA-00001" &&
          /\bSTL_UK_11_02\b/i.test(error.message)
        )
          fail(409, "Rekod bertindih. Semak maklumat yang dimasukkan.");
        throw error;
      }
    },
    area: (id) => pool.use((connection) => readArea(connection, id)),
    activeAssignments: (areaId) =>
      pool.use((connection) =>
        queryRows<AreaAssignment>(
          connection,
          `SELECT ${assignmentFields} FROM ${areaAssignments} WHERE AREA_ID=:areaId AND ${current}`,
          { areaId },
        ),
      ),
    activePic: (userId, districtId) =>
      pool.use((connection) => activePic(connection, userId, districtId)),
    async replaceArea(data, districtId, operator) {
      const { assignment, mail } = await staffTransaction(
        operator,
        "areas.assign",
        async (connection) => {
          await lock(connection, areas, data.areaId);
          const area = await readArea(connection, data.areaId);
          if (area.districtId !== districtId)
            fail(403, "Di luar kawasan kuasa.");
          await connection.execute(
            `SELECT ID FROM ${appointments} WHERE USER_ID=:id AND ROLE_ID='PIC_KAWASAN'
           ORDER BY ID FOR UPDATE WAIT 5`,
            { id: data.userId },
          );
          const requirePic = async () => {
            if (!(await activePic(connection, data.userId, districtId)))
              fail(
                400,
                "PIC tidak mempunyai pelantikan aktif bagi daerah ini.",
              );
          };
          await requirePic();
          await connection.execute(
            `UPDATE ${areaAssignments} SET ENDS_AT=SYSTIMESTAMP WHERE AREA_ID=:areaId AND ENDS_AT IS NULL`,
            { areaId: data.areaId },
          );
          const id = randomUUID();
          await connection.execute(
            `INSERT INTO ${areaAssignments} (ID,AREA_ID,USER_ID,REASON,ASSIGNED_BY)
          VALUES (:id,:areaId,:userId,:reason,:assignedBy)`,
            { ...data, id, assignedBy: operator.userId },
          );
          await audit.append(connection, {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "AREA_REASSIGNED",
            target: data.areaId,
            metadata: { userId: data.userId, reason: data.reason },
          });
          const assignment = await first<AreaAssignment>(
            connection,
            `SELECT ${assignmentFields} FROM ${areaAssignments} WHERE ID=:id`,
            { id },
          );
          const mail = await notice.queue(
            connection,
            data.userId,
            "AREA_ASSIGNMENT",
            "Pelantikan kawasan",
            `Anda ditugaskan ke ${area.name}. Sebab: ${data.reason}`,
          );
          await requirePic();
          return { assignment, mail };
        },
        { targets: [data.userId], district: districtId },
      );
      await notice.send(mail);
      return assignment;
    },
    templates: () =>
      pool.transaction(async (connection) => {
        await connection.execute("SET TRANSACTION READ ONLY");
        const rows = await queryRows<TemplateDefinition>(
          connection,
          `SELECT ID AS "id", NAME AS "name", CATEGORY AS "category" FROM ${templates} ORDER BY NAME,ID`,
          {},
        );
        const result: (TemplateDefinition & { versions: TemplateVersion[] })[] =
          [];
        for (const row of rows)
          result.push({
            ...row,
            versions: await queryRows<TemplateVersion>(
              connection,
              `SELECT ${templateFields} FROM ${versions} WHERE TEMPLATE_ID=:id ORDER BY VERSION DESC`,
              { id: row.id },
            ),
          });
        return result;
      }),
    createTemplate: (name, category, content, operator) =>
      staffTransaction(operator, "templates.write", async (connection) => {
        const id = randomUUID();
        await connection.execute(
          `INSERT INTO ${templates} (ID,NAME,CATEGORY) VALUES (:id,:name,:category)`,
          { id, name, category },
        );
        await version(connection, id, content, operator.userId, 1);
        await audit.append(connection, {
          actorId: operator.userId,
          activeRole: operator.activeRole,
          action: "TEMPLATE_CREATED",
          target: id,
        });
        return { id, name, category };
      }),
    newTemplateVersion: (templateId, content, operator) =>
      staffTransaction(operator, "templates.write", async (connection) => {
        await lock(connection, templates, templateId);
        const row = await first<{ LAST_VERSION: number }>(
          connection,
          `SELECT COALESCE(MAX(VERSION),0) AS LAST_VERSION FROM ${versions} WHERE TEMPLATE_ID=:templateId`,
          { templateId },
        );
        const created = await version(
          connection,
          templateId,
          content,
          operator.userId,
          row.LAST_VERSION + 1,
        );
        await audit.append(connection, {
          actorId: operator.userId,
          activeRole: operator.activeRole,
          action: "TEMPLATE_VERSION_CREATED",
          target: created.id,
        });
        return created;
      }),
    templatePreview: (id) =>
      pool.use(async (connection) => {
        const [row] = await queryRows<{
          version: number;
          content: string;
          createdAt: Date;
          name: string;
        }>(
          connection,
          `SELECT V.VERSION AS "version",V.CONTENT AS "content",V.CREATED_AT AS "createdAt",T.NAME AS "name"
         FROM ${versions} V JOIN ${templates} T ON T.ID=V.TEMPLATE_ID WHERE V.ID=:id`,
          { id },
        );
        if (!row) return null;
        const { name, ...value } = row;
        return { ...value, template: { name } };
      }),
    activateTemplate: (id, operator) =>
      staffTransaction(operator, "templates.write", async (connection) => {
        const { TEMPLATE_ID: templateId } = await first<{
          TEMPLATE_ID: string;
        }>(connection, `SELECT TEMPLATE_ID FROM ${versions} WHERE ID=:id`, {
          id,
        });
        await lock(connection, templates, templateId);
        await connection.execute(
          `UPDATE ${versions} SET STATUS='ARCHIVED' WHERE TEMPLATE_ID=:templateId AND STATUS='ACTIVE'`,
          { templateId },
        );
        requireRecord(
          (await affected(
            connection,
            `UPDATE ${versions} SET STATUS='ACTIVE',ACTIVATED_BY=:actorId WHERE ID=:id`,
            { id, actorId: operator.userId },
          )) || null,
        );
        await audit.append(connection, {
          actorId: operator.userId,
          activeRole: operator.activeRole,
          action: "TEMPLATE_ACTIVATED",
          target: id,
        });
      }),
  };
}
