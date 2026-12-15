import type { User, UserRoleAssignment } from "@prisma/client";
import {
  db,
  dispatchMail,
  issueIdentity,
  origin,
  queueNotification,
} from "./core.js";
import { fail } from "./auth.js";
import {
  withStaffAuthority,
  type StaffOperator,
} from "./staff-mutation-authority.js";
import {
  queueStaffAppointment,
  trainingStaffingEnabled,
} from "./training-staffing.js";

export const publicAccountFields = {
  id: true,
  name: true,
  email: true,
  phone: true,
  kind: true,
  status: true,
  emailVerified: true,
  identificationMasked: true,
} as const;
export type PublicAccount = Pick<User, keyof typeof publicAccountFields>;
export type Appointment = Pick<
  UserRoleAssignment,
  | "roleId"
  | "departmentId"
  | "districtId"
  | "startsAt"
  | "endsAt"
  | "reference"
  | "authorizedBy"
>;

type AppointmentScope = {
  districts: (string | null)[];
  appointmentKind?: "TEMPORARY" | "ACTING";
  guard: boolean;
};

export const postgresAdmin = {
  staffingEnabled: () => trainingStaffingEnabled("postgres"),
  async users() {
    return db.user.findMany({
      take: 100,
      orderBy: { createdAt: "desc" },
      select: { ...publicAccountFields, roles: true },
    });
  },
  async roles() {
    return db.role.findMany({ include: { permissions: true } });
  },
  async departments() {
    return db.department.findMany();
  },
  async departmentExists(id: string) {
    return !!(await db.department.findUnique({ where: { id } }));
  },
  async createOfficer(
    data: Pick<User, "name" | "email" | "phone">,
    appointment: Appointment,
    operator: StaffOperator,
  ) {
    const { user, mail } = await db.$transaction((tx) =>
      withStaffAuthority(tx, operator, "users.manage", async () => {
        const user = await tx.user.create({
          data: { ...data, kind: "OFFICER" },
          select: publicAccountFields,
        });
        await tx.userRoleAssignment.create({
          data: { ...appointment, userId: user.id },
        });
        await tx.auditLog.create({
          data: {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "OFFICER_INVITE",
            target: user.id,
          },
        });
        const identity = await issueIdentity(user.id, "OFFICER_INVITE", tx);
        const mail = await queueNotification(
          tx,
          user.id,
          "INVITATION",
          "Jemputan pegawai STAYLink",
          "Sila aktifkan akaun dan daftar MFA.",
          `${origin}/aktifkan?type=OFFICER_INVITE&token=${identity}`,
        );
        return { user, mail };
      }),
    );
    await dispatchMail(mail.id);
    return user;
  },
  async status(
    id: string,
    status: string,
    reason: string,
    operator: StaffOperator,
  ) {
    const mail = await db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "users.manage",
        async () => {
          await tx.user.update({ where: { id }, data: { status } });
          await tx.session.deleteMany({ where: { userId: id } });
          await tx.auditLog.create({
            data: {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "ACCOUNT_STATUS_CHANGED",
              target: id,
              metadata: { reason },
            },
          });
          return queueNotification(
            tx,
            id,
            "SECURITY",
            "Status akaun berubah",
            `${status}: ${reason}`,
          );
        },
        { targets: [id] },
      ),
    );
    await dispatchMail(mail.id);
  },
  async resetMfa(userId: string, reason: string, operator: StaffOperator) {
    const mail = await db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "users.manage",
        async () => {
          await tx.mfaFactor.deleteMany({ where: { userId } });
          await tx.recoveryCode.deleteMany({ where: { userId } });
          await tx.session.deleteMany({ where: { userId } });
          await tx.auditLog.create({
            data: {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "MFA_ADMIN_RESET",
              target: userId,
              metadata: { reason },
            },
          });
          return queueNotification(
            tx,
            userId,
            "SECURITY",
            "MFA ditetapkan semula",
            "Daftar faktor MFA baharu pada login seterusnya.",
          );
        },
        { targets: [userId] },
      ),
    );
    await dispatchMail(mail.id);
  },
  async assignRole(
    userId: string,
    data: Omit<Appointment, "districtId">,
    operator: StaffOperator,
    { districts, appointmentKind, guard }: AppointmentScope,
  ) {
    const { appointments, mail } = await db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "roles.manage",
        async () => {
          const user = await tx.user.findUniqueOrThrow({
            where: { id: userId },
            select: { kind: true, email: true },
          });
          if (user.kind !== "OFFICER") fail(400, "Pelantikan pegawai sahaja.");
          if (appointmentKind) {
            const actor = await tx.user.findUniqueOrThrow({
              where: { id: operator.userId },
              select: { email: true },
            });
            if (
              !trainingStaffingEnabled("postgres") ||
              !user.email.toLowerCase().endsWith("@example.test") ||
              !actor.email.toLowerCase().endsWith("@example.test")
            )
              fail(404, "Pelantikan latihan tidak tersedia.");
          }
          const appointments = [];
          for (const districtId of districts) {
            if (
              guard &&
              (await tx.userRoleAssignment.findFirst({
                where: {
                  userId,
                  roleId: data.roleId,
                  status: "ACTIVE",
                  ...(data.endsAt && { startsAt: { lt: data.endsAt } }),
                  AND: [
                    {
                      OR: [{ endsAt: null }, { endsAt: { gt: data.startsAt } }],
                    },
                    ...(districtId
                      ? [{ OR: [{ districtId: null }, { districtId }] }]
                      : []),
                  ],
                },
                select: { id: true },
              }))
            )
              fail(409, "Pelantikan latihan bertindih dalam skop yang sama.");
            const appointment = await tx.userRoleAssignment.create({
              data: { ...data, userId, districtId, appointmentKind },
            });
            appointments.push(appointment);
            await tx.auditLog.create({
              data: {
                actorId: operator.userId,
                activeRole: operator.activeRole,
                action: "ROLE_ASSIGNED",
                target: appointment.id,
                metadata: {
                  districtId,
                  appointmentKind: appointment.appointmentKind,
                },
              },
            });
            if (appointmentKind)
              await queueStaffAppointment(tx, appointment, "START");
          }
          const mail = appointmentKind
            ? null
            : await queueNotification(
                tx,
                userId,
                "ROLE",
                "Pelantikan peranan",
                `Peranan ${data.roleId} ditambah.`,
              );
          return { appointments, mail };
        },
        { targets: [userId] },
      ),
    );
    if (mail) await dispatchMail(mail.id);
    return appointments;
  },
  async appointment(id: string) {
    return db.userRoleAssignment.findUniqueOrThrow({ where: { id } });
  },
  async revoke(appointment: UserRoleAssignment, operator: StaffOperator) {
    const { id, userId, roleId } = appointment;
    const mail = await db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "roles.manage",
        async () => {
          const count = await tx.$executeRaw`UPDATE user_role_assignments
          SET status='REVOKED', "endsAt"=(clock_timestamp() AT TIME ZONE 'UTC')
          WHERE id=${id} AND "userId"=${userId} AND status<>'REVOKED'`;
          if (!count) return null;
          await tx.session.deleteMany({ where: { userId } });
          await tx.auditLog.create({
            data: {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "ROLE_REVOKED",
              target: id,
            },
          });
          if (appointment.appointmentKind !== "STANDARD") {
            await queueStaffAppointment(tx, appointment, "REVOKE");
            return null;
          }
          return queueNotification(
            tx,
            userId,
            "ROLE",
            "Pelantikan ditamatkan",
            `Peranan ${roleId} ditamatkan.`,
          );
        },
        { targets: [userId] },
      ),
    );
    if (mail) await dispatchMail(mail.id);
  },
  async areas(districts?: string[]) {
    return db.area.findMany({
      where: districts ? { districtId: { in: districts } } : {},
      include: {
        district: true,
        assignments: { orderBy: { createdAt: "desc" } },
      },
    });
  },
  async officers() {
    return db.user.findMany({
      where: { kind: "OFFICER", status: "ACTIVE" },
      select: { id: true, name: true, roles: true },
    });
  },
  async newArea(
    data: { name: string; districtId: string },
    operator: StaffOperator,
  ) {
    return db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "areas.write",
        async () => {
          const area = await tx.area.create({ data });
          await tx.auditLog.create({
            data: {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "AREA_CREATED",
              target: area.id,
            },
          });
          return area;
        },
        { district: data.districtId },
      ),
    );
  },
  async area(id: string) {
    return db.area.findUniqueOrThrow({ where: { id } });
  },
  async activeAssignments(areaId: string) {
    const now = new Date();
    return db.areaAssignment.findMany({
      where: {
        areaId,
        startsAt: { lte: now },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
      },
    });
  },
  async activePic(userId: string, districtId: string) {
    const now = new Date();
    return !!(await db.user.findFirst({
      where: {
        id: userId,
        status: "ACTIVE",
        roles: {
          some: {
            roleId: "PIC_KAWASAN",
            status: "ACTIVE",
            startsAt: { lte: now },
            AND: [
              { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
              { OR: [{ districtId: null }, { districtId }] },
            ],
          },
        },
      },
      select: { id: true },
    }));
  },
  async replaceArea(
    data: { areaId: string; userId: string; reason: string },
    districtId: string,
    operator: StaffOperator,
  ) {
    const { assignment, mail } = await db.$transaction((tx) =>
      withStaffAuthority(
        tx,
        operator,
        "areas.assign",
        async () => {
          await tx.$queryRaw`SELECT id FROM areas WHERE id=${data.areaId} FOR UPDATE`;
          const area = await tx.area.findUniqueOrThrow({
            where: { id: data.areaId },
          });
          if (area.districtId !== districtId)
            fail(403, "Di luar kawasan kuasa.");
          await tx.$queryRaw`SELECT id FROM user_role_assignments
          WHERE "userId"=${data.userId} AND "roleId"='PIC_KAWASAN' ORDER BY id FOR SHARE`;
          const requirePic = async () => {
            const [row] = await tx.$queryRaw<{ eligible: boolean }[]>`
            WITH now AS MATERIALIZED (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS instant)
            SELECT EXISTS (SELECT 1 FROM users u JOIN user_role_assignments a ON a."userId"=u.id
              CROSS JOIN now WHERE u.id=${data.userId} AND u.kind='OFFICER' AND u.status='ACTIVE'
              AND a."roleId"='PIC_KAWASAN' AND a.status='ACTIVE' AND a."startsAt"<=now.instant
              AND (a."endsAt" IS NULL OR a."endsAt">now.instant)
              AND (a."districtId" IS NULL OR a."districtId"=${districtId})) AS eligible`;
            if (!row?.eligible)
              fail(
                400,
                "PIC tidak mempunyai pelantikan aktif bagi daerah ini.",
              );
          };
          await requirePic();
          await tx.$executeRaw`UPDATE area_assignments SET "endsAt"=(clock_timestamp() AT TIME ZONE 'UTC')
          WHERE "areaId"=${data.areaId} AND "endsAt" IS NULL`;
          const assignment = await tx.areaAssignment.create({
            data: { ...data, assignedBy: operator.userId },
          });
          await tx.auditLog.create({
            data: {
              actorId: operator.userId,
              activeRole: operator.activeRole,
              action: "AREA_REASSIGNED",
              target: data.areaId,
              metadata: { userId: data.userId, reason: data.reason },
            },
          });
          const mail = await queueNotification(
            tx,
            data.userId,
            "AREA_ASSIGNMENT",
            "Pelantikan kawasan",
            `Anda ditugaskan ke ${area.name}. Sebab: ${data.reason}`,
          );
          await requirePic();
          return { assignment, mail };
        },
        { targets: [data.userId], district: districtId },
      ),
    );
    await dispatchMail(mail.id);
    return assignment;
  },
  async templates() {
    return db.templateDefinition.findMany({
      include: { versions: { orderBy: { version: "desc" } } },
      orderBy: { name: "asc" },
    });
  },
  async createTemplate(
    name: string,
    category: string,
    content: string,
    operator: StaffOperator,
  ) {
    return db.$transaction((tx) =>
      withStaffAuthority(tx, operator, "templates.write", async () => {
        const template = await tx.templateDefinition.create({
          data: {
            name,
            category,
            versions: {
              create: { version: 1, content, createdBy: operator.userId },
            },
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "TEMPLATE_CREATED",
            target: template.id,
          },
        });
        return template;
      }),
    );
  },
  async newTemplateVersion(
    templateId: string,
    content: string,
    operator: StaffOperator,
  ) {
    return db.$transaction((tx) =>
      withStaffAuthority(tx, operator, "templates.write", async () => {
        await tx.$queryRaw`SELECT id FROM template_definitions WHERE id=${templateId} FOR UPDATE`;
        const max = await tx.templateVersion.aggregate({
          where: { templateId },
          _max: { version: true },
        });
        const version = await tx.templateVersion.create({
          data: {
            templateId,
            version: (max._max.version ?? 0) + 1,
            content,
            createdBy: operator.userId,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "TEMPLATE_VERSION_CREATED",
            target: version.id,
          },
        });
        return version;
      }),
    );
  },
  async templatePreview(id: string) {
    return db.templateVersion.findUnique({
      where: { id },
      select: {
        version: true,
        content: true,
        createdAt: true,
        template: { select: { name: true } },
      },
    });
  },
  async activateTemplate(id: string, operator: StaffOperator) {
    await db.$transaction((tx) =>
      withStaffAuthority(tx, operator, "templates.write", async () => {
        const row = await tx.templateVersion.findUniqueOrThrow({
          where: { id },
        });
        await tx.$queryRaw`SELECT id FROM template_definitions WHERE id=${row.templateId} FOR UPDATE`;
        await tx.templateVersion.updateMany({
          where: { templateId: row.templateId, status: "ACTIVE" },
          data: { status: "ARCHIVED" },
        });
        if (
          !(
            await tx.templateVersion.updateMany({
              where: { id },
              data: { status: "ACTIVE", activatedBy: operator.userId },
            })
          ).count
        )
          fail(404, "Rekod tidak ditemui.");
        await tx.auditLog.create({
          data: {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "TEMPLATE_ACTIVATED",
            target: id,
          },
        });
      }),
    );
  },
};
export type AdminRepository = typeof postgresAdmin;
