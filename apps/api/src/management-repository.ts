import { authorityDenialActions } from "./synthetic-authority-denial.js";
import { db } from "./core.js";
import {
  withStaffAuthority,
  type StaffOperator,
} from "./staff-mutation-authority.js";

type ConfigChange = {
  key: string;
  value: string | number | boolean;
  reason: string;
};

export const postgresManagement = {
  async markNotificationRead(id: string, userId: string) {
    return db.notification.updateMany({
      where: { id, userId },
      data: { readAt: new Date() },
    });
  },
  async configurations(scope: string) {
    return db.systemConfiguration.findMany({
      where: { key: { startsWith: `${scope}.` } },
      include: { versions: { orderBy: { createdAt: "desc" }, take: 10 } },
    });
  },
  async changeConfiguration(
    { key, value, reason }: ConfigChange,
    scope: "technical" | "operations",
    operator: StaffOperator,
  ) {
    await db.$transaction((tx) =>
      withStaffAuthority(tx, operator, `config.${scope}`, async () => {
        await tx.systemConfiguration.upsert({
          where: { key },
          create: { key, value },
          update: { value },
        });
        await tx.configurationVersion.create({
          data: { key, value, changedBy: operator.userId, reason },
        });
        await tx.auditLog.create({
          data: {
            actorId: operator.userId,
            activeRole: operator.activeRole,
            action: "CONFIG_CHANGED",
            target: key,
          },
        });
      }),
    );
  },
  async auditHistory(userId?: string) {
    if (!userId)
      return db.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 100,
      });
    const areas = await db.area.findMany();
    const assignments = await db.areaAssignment.findMany({
      where: { assignedBy: userId },
    });
    return db.auditLog.findMany({
      where: {
        action: { notIn: Object.values(authorityDenialActions) },
        OR: [
          { actorId: userId },
          {
            action: "AREA_REASSIGNED",
            target: {
              in: assignments
                .map((assignment) => assignment.areaId)
                .filter((areaId) => areas.some((area) => area.id === areaId)),
            },
          },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  },
  async emailStatus() {
    await db.$queryRaw`SELECT 1`;
    return db.emailDeliveryLog.groupBy({ by: ["status"], _count: true });
  },
};

export type ManagementRepository = typeof postgresManagement;
export type Configuration = Awaited<
  ReturnType<ManagementRepository["configurations"]>
>[number];
