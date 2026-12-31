import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db, audit, notify } from "./core.js";
import { authorize, session, fail } from "./auth.js";
import { appointmentWindow, mayManageActing } from "./acting-policy.js";

const district = z.enum(["SPU", "SPT", "SPS"]);
const actingRole = z.enum(["PIC_KAWASAN", "PPSK", "ARKITEK_KAWASAN", "PENGARAH_OPERASI"]);
const field = z.enum(["areas", "settings", "audit", "users"]);
const visibilityKey = "operations.visibility";
const appointmentId = (req: { params: unknown }) =>
  z.object({ id: z.uuid() }).parse(req.params).id;

function director(s: Awaited<ReturnType<typeof authorize>>) {
  if (!mayManageActing(s.assignments))
    fail(403, "Pelantikan pemangku memerlukan Pengarah hakiki yang aktif.");
}

export async function systemSettingsRoutes(app: FastifyInstance) {
  app.get("/api/system/officers", async (req) => {
    await authorize(req, "officers.read");
    return db.user.findMany({
      where: { kind: "OFFICER", status: "ACTIVE" },
      select: { id: true, name: true, roles: { select: { roleId: true, districtId: true, status: true, startsAt: true, endsAt: true } } },
      orderBy: { name: "asc" },
    });
  });
  app.get("/api/system/acting", async (req) => {
    const s = await session(req);
    if (s.user.kind !== "OFFICER") fail(403, "Akaun pegawai diperlukan.");
    const all = s.activeRole === "PENGARAH_OPERASI" || s.activeRole === "PENTADBIR_ICT";
    return db.userRoleAssignment.findMany({
      where: { reference: { startsWith: "PEMANGKUAN:" }, ...(all ? {} : { userId: s.userId }) },
      select: { id: true, userId: true, roleId: true, districtId: true, startsAt: true, endsAt: true, status: true, reference: true, authorizedBy: true,
        user: { select: { name: true } } },
      orderBy: { createdAt: "desc" }, take: 200,
    });
  });
  app.post("/api/system/acting", async (req, reply) => {
    const s = await authorize(req, "roles.delegate");director(s);
    const b = z.object({ userId: z.uuid(), roleId: actingRole,
      districtId: district.optional(), from: z.iso.date(), until: z.iso.date(),
      reason: z.string().trim().min(10).max(500) }).strict().parse(req.body);
    if (b.userId === s.userId) fail(403, "Pemangkuan diri sendiri tidak dibenarkan.");
    if (b.roleId === "PENGARAH_OPERASI" ? b.districtId !== undefined : b.districtId === undefined)
      fail(400, "Skop daerah tidak sepadan dengan jawatan dipangku.");
    let window: ReturnType<typeof appointmentWindow>;
    try { window = appointmentWindow(b.from, b.until); }
    catch { fail(400, "Julat tarikh pemangkuan tidak sah."); }
    const target = await db.user.findUnique({ where: { id: b.userId }, select: { id: true, kind: true, status: true } });
    if (!target || target.kind !== "OFFICER" || target.status !== "ACTIVE") fail(400, "Pilih akaun pegawai aktif.");
    const created = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${b.userId} FOR UPDATE`;
      const overlap = await tx.userRoleAssignment.findFirst({ where: {
        userId: b.userId, roleId: b.roleId, districtId: b.districtId ?? null,
        status: "ACTIVE", startsAt: { lt: window.endsAt },
        OR: [{ endsAt: null }, { endsAt: { gt: window.startsAt } }],
      } });
      if (overlap) fail(409, "Pelantikan jawatan dan daerah ini bertindih.");
      const a = await tx.userRoleAssignment.create({ data: {
        userId: b.userId, roleId: b.roleId, districtId: b.districtId ?? null,
        departmentId: "BANGUNAN", startsAt: window.startsAt, endsAt: window.endsAt,
        reference: `PEMANGKUAN: ${b.reason}`, authorizedBy: s.userId,
      } });
      await tx.auditLog.create({ data: { actorId: s.userId, activeRole: s.activeRole,
        action: "ACTING_APPOINTMENT_CREATED", target: a.id,
        metadata: { userId: b.userId, roleId: b.roleId, districtId: b.districtId ?? null,
          startsAt: window.startsAt.toISOString(), endsAt: window.endsAt.toISOString(), reason: b.reason } } });
      return a;
    });
    await notify(b.userId, "ROLE", "Pemangkuan sementara",
      `Pelantikan ${b.roleId} ${b.districtId ?? "semua daerah"} sehingga ${b.until}.`);
    reply.code(201);return created;
  });
  app.post("/api/system/acting/:id/end", async (req) => {
    const s = await authorize(req, "roles.delegate");director(s);
    const { reason } = z.object({ reason: z.string().trim().min(10).max(500) }).strict().parse(req.body);
    const id = appointmentId(req);
    const a = await db.userRoleAssignment.findUnique({ where: { id } });
    if (!a || !a.reference.startsWith("PEMANGKUAN:")) fail(404, "Pemangkuan tidak ditemui.");
    if (a.userId === s.userId) fail(403, "Pemangkuan diri sendiri tidak boleh diubah.");
    const now = new Date();
    const count = await db.$transaction(async tx => {
      const result = await tx.userRoleAssignment.updateMany({ where: { id, status: "ACTIVE" },
        data: { status: "REVOKED", endsAt: now } });
      if (result.count) {
        await tx.session.deleteMany({ where: { userId: a.userId } });
        await tx.auditLog.create({ data: { actorId: s.userId, activeRole: s.activeRole,
          action: "ACTING_APPOINTMENT_ENDED", target: id, metadata: { reason, userId: a.userId } } });
      }
      return result.count;
    });
    if (!count) fail(409, "Pelantikan sudah ditamatkan.");
    await notify(a.userId, "ROLE", "Pemangkuan ditamatkan", reason);
    return { ok: true };
  });
  app.get("/api/system/my-visibility", async req => {
    const s = await session(req);
    const row = await db.systemConfiguration.findUnique({ where: { key: visibilityKey } });
    const all = (row?.value || {}) as Record<string, Record<string, boolean>>;
    return s.activeRole === "PENGARAH_OPERASI" ? {} : all[s.userId] || {};
  });
  app.get("/api/system/visibility", async req => {
    await authorize(req, "view.manage");
    const row = await db.systemConfiguration.findUnique({ where: { key: visibilityKey } });
    return row?.value || {};
  });
  app.post("/api/system/visibility/:id", async req => {
    const s = await authorize(req, "view.manage"), userId = appointmentId(req);
    const b = z.object({ field, visible: z.boolean(), reason: z.string().trim().min(10).max(500) }).strict().parse(req.body);
    const target = await db.user.findUnique({ where: { id: userId }, select: { id: true, kind: true, roles: true } });
    if (!target || target.kind !== "OFFICER") fail(400, "Akaun pegawai diperlukan.");
    if (target.roles.some(a => a.roleId === "PENGARAH_OPERASI" && a.status === "ACTIVE"))
      fail(403, "Paparan Pengarah tidak boleh disembunyikan.");
    if (userId === s.userId && !b.visible) fail(403, "Paparan sendiri tidak boleh disembunyikan.");
    await db.systemConfiguration.createMany({
      data: [{ key: visibilityKey, value: {} }], skipDuplicates: true,
    });
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT key FROM system_configurations WHERE key = ${visibilityKey} FOR UPDATE`;
      const row = await tx.systemConfiguration.findUnique({ where: { key: visibilityKey } });
      const all = (row?.value || {}) as Record<string, Record<string, boolean>>;
      const next = { ...all, [userId]: { ...all[userId], [b.field]: b.visible } };
      await tx.systemConfiguration.upsert({ where: { key: visibilityKey },
        create: { key: visibilityKey, value: next }, update: { value: next } });
      await tx.configurationVersion.create({ data: { key: visibilityKey, value: next, changedBy: s.userId, reason: b.reason } });
      await tx.auditLog.create({ data: { actorId: s.userId, activeRole: s.activeRole,
        action: "VIEW_VISIBILITY_CHANGED", target: userId,
        metadata: { field: b.field, visible: b.visible, reason: b.reason } } });
    });
    await audit(s.userId, s.activeRole, "VIEW_VISIBILITY_SAVED", userId);
    return { ok: true };
  });
}
