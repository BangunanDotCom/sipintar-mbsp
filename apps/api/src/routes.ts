import { trainingCaseTransfersEnabled } from "./synthetic-case-transfers.js";
import { queueStaffAppointment, trainingStaffingEnabled } from "./training-staffing.js";
import { withStaffAuthority } from "./staff-mutation-authority.js";
import { trainingRemindersEnabled } from "./training-reminders.js";
import { unicodeTrainingPdf, trainingPdfDigest, UnsupportedTrainingGlyph } from "./synthetic-letter-pdf.js";
import { delegationRoutes } from "./delegation-routes.js";
import { syntheticPortalDatabase } from "./synthetic-portal-gate.js";
import { loadSyntheticOwnerPolicy } from "./synthetic-owner-policy.js";
import { completionSandbox } from "./synthetic-completion-gate.js";
import { premisesRoutes } from "./premises.js";
import { premiseFloorRoutes } from "./premise-floors.js";
import { premiseUnitRoutes } from "./premise-units.js";
import { applicationDocumentRoutes } from "./application-documents.js";
import { delegationLimitMiB, UPLOAD_CATEGORIES, uploadLimitMiB, uploadPolicyKey, uploadCategoryForKey } from "./upload-policy.js";
import { applicationDraftRoutes } from "./application-drafts.js";
import argon2 from "argon2";
import { protectIdentification } from "./identity.js";
import { identificationSchema } from "../../../packages/shared/src/index.js";
import {
  companyInvitationRoutes,
  validRepresentative,
} from "./company-invitations.js";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db, audit, dispatchMail, queueNotification, safeUser } from "./core.js";
import { authorize, session, fail } from "./auth.js";
import {
  companySchema,
  roles,
  isCurrent,
  templateCategories,
} from "../../../packages/shared/src/index.js";
import {
  inviteOfficer,
  assignArea,
  dashboard,
  resolvePic,
} from "./services.js";
const id = (r: any) => z.object({ id: z.string().uuid() }).parse(r.params).id;
const roleSchema = z.enum(
  Object.keys(roles) as [keyof typeof roles, ...(keyof typeof roles)[]],
);
const scopedDistricts = (s: any) =>
  s.assignments.some((a: any) => !a.districtId)
    ? undefined
    : s.assignments.map((a: any) => a.districtId);
async function ownCompany(req: any, companyId: string) {
  const s = await authorize(req, "companies");
  const representative = await db.companyRepresentative.findUnique({
    where: { userId_companyId: { userId: s.userId, companyId } },
  });
  if (!representative || !validRepresentative(representative))
    fail(404, "Rekod tidak ditemui.");
  return s;
}
export async function routes(app: FastifyInstance) {
  await companyInvitationRoutes(app);
  await applicationDraftRoutes(app);
  await premisesRoutes(app);
  await premiseFloorRoutes(app);
  await premiseUnitRoutes(app);
  await applicationDocumentRoutes(app);
  app.post("/api/profile/identification", async (req) => {
    const s = await session(req);
    if (s.user.kind !== "APPLICANT") fail(403, "Akaun pemohon diperlukan.");
    const b = z
      .object({
        identificationNumber: identificationSchema,
        currentPassword: z.string().max(128),
      })
      .parse(req.body);
    if (s.user.identificationHash)
      fail(
        409,
        "Nombor pengenalan telah ditetapkan. Hubungi pentadbir untuk pembetulan.",
      );
    if (
      !s.user.passwordHash ||
      !(await argon2.verify(s.user.passwordHash, b.currentPassword))
    )
      fail(400, "Kata laluan semasa tidak sah.");
    const data = protectIdentification(b.identificationNumber);
    const claimed = await db.user.updateMany({
      where: { id: s.userId, identificationHash: null },
      data,
    });
    if (!claimed.count) fail(409, "Nombor pengenalan telah ditetapkan.");
    await audit(s.userId, s.activeRole, "IDENTIFICATION_ADDED", s.userId);
    return { identificationMasked: data.identificationMasked };
  });
  app.get("/api/public/districts", () =>
    db.district.findMany({ orderBy: { id: "asc" } }),
  );
  app.get("/api/dashboard", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const data = await dashboard(await session(req));
    const policy = syntheticPortalDatabase() ? loadSyntheticOwnerPolicy() : null;
    reply.header("Cache-Control", "private, no-store");
    return { ...data, training: {
      caseTransfers: policy?.config.review.enabled === true && trainingCaseTransfersEnabled(),
      review: policy?.config.review.enabled === true,
      reminders: policy?.config.review.enabled === true && trainingRemindersEnabled(),
      completion: policy?.config.review.enabled === true &&
        policy.config.billing.mode === "MOCK" && completionSandbox(),
    } };
  });
  app.patch("/api/profile", async (req) => {
    const s = await session(req);
    const b = z
      .object({
        name: z.string().trim().min(3).max(120),
        phone: z.string().regex(/^\+?[0-9 -]{8,20}$/),
      })
      .parse(req.body);
    const u = await db.user.update({ where: { id: s.userId }, data: b });
    await audit(s.userId, s.activeRole, "PROFILE_UPDATED", s.userId);
    return safeUser(u);
  });
  app.post("/api/notifications/:id/read", async (req) => {
    const s = await session(req);
    return db.notification.updateMany({
      where: { id: id(req), userId: s.userId },
      data: { readAt: new Date() },
    });
  });
  app.post("/api/companies", async (req, reply) => {
    const s = await authorize(req, "companies");
    if (!s.user.identificationHash)
      fail(409, "Lengkapkan nombor pengenalan dalam Profil saya dahulu.");
    const b = companySchema.parse(req.body);
    if (b.endsAt && new Date(b.endsAt) <= new Date())
      fail(400, "Tarikh tamat mesti pada masa hadapan.");
    const { authorityType, endsAt, ...data } = b;
    let c;
    try {
      c = await db.company.create({
        data: {
          ...data,
          representatives: {
            create: {
              userId: s.userId,
              authorityType,
              canManageRepresentatives: true,
              endsAt: endsAt ? new Date(endsAt) : null,
            },
          },
        },
      });
    } catch (e: any) {
      if (e.code === "P2002")
        fail(
          409,
          "Nombor SSM telah didaftarkan. Hubungi bantuan untuk pengesahan perwakilan; akses tidak diberikan secara automatik.",
        );
      throw e;
    }
    await audit(s.userId, s.activeRole, "COMPANY_CREATED", c.id);
    reply.code(201);
    return c;
  });
  app.patch("/api/companies/:id", async (req) => {
    const companyId = id(req),
      s = await ownCompany(req, companyId);
    const b = companySchema
      .pick({ name: true, address: true, phone: true, email: true })
      .parse(req.body);
    const result = await db.company.update({
      where: { id: companyId },
      data: { ...b, informationStatus: "UNVERIFIED" },
    });
    await audit(s.userId, s.activeRole, "COMPANY_UPDATED", companyId);
    return result;
  });
  app.post("/api/companies/:id/representatives", async (req) => {
    const companyId = id(req);
    await ownCompany(req, companyId);
    fail(
      409,
      "Gunakan jemputan wakil syarikat; penerima perlu menerima melalui akaun sendiri.",
    );
  });
  app.get("/api/upload-limits", async (req) => {
    await session(req);
    const setting = await db.systemConfiguration.findUnique({ where: { key: "technical.upload_delegation_mib" } });
    const maxMiB = delegationLimitMiB(setting?.value);
    const settings = await db.systemConfiguration.findMany({
      where: { key: { in: Object.keys(UPLOAD_CATEGORIES).map((category) => uploadPolicyKey(category as keyof typeof UPLOAD_CATEGORIES)) } },
    });
    const values = new Map(settings.map((item) => [item.key, item.value]));
    const categories = Object.fromEntries(
      (Object.keys(UPLOAD_CATEGORIES) as (keyof typeof UPLOAD_CATEGORIES)[]).map((category) => [
        category, {
          maxMiB: uploadLimitMiB(category, values.get(uploadPolicyKey(category))),
          mime: UPLOAD_CATEGORIES[category].mime,
        },
      ]),
    );
    return { delegationPdfMiB: maxMiB, categories };
  });
  await delegationRoutes(app);
  app.get("/api/admin/users", async (req) => {
    const s = await authorize(req, "users.manage");
    await audit(s.userId, s.activeRole, "USERS_READ");
    const users = await db.user.findMany({
      take: 100,
      orderBy: { createdAt: "desc" },
      include: { roles: true },
    });
    return users.map((u) => ({ ...safeUser(u), roles: u.roles }));
  });
  app.get("/api/admin/roles", async (req) => {
    await authorize(req, "roles.manage");
    return db.role.findMany({ include: { permissions: true } });
  });
  app.get("/api/admin/departments", async (req) => {
    await authorize(req, "roles.manage");
    return db.department.findMany();
  });
  app.post("/api/admin/officers", async (req, reply) => {
    const s = await authorize(req, "users.manage");
    const b = z
      .object({
        name: z.string().min(3).max(120),
        email: z.email().transform((x) => x.toLowerCase()),
        phone: z.string().min(8).max(20),
        roleId: roleSchema,
        departmentId: z.string(),
        districtId: z.enum(["SPU", "SPT", "SPS"]).optional(),
        reference: z.string().min(5).max(200),
        startsAt: z.iso.datetime().optional(),
        endsAt: z.iso.datetime().optional(),
      })
      .parse(req.body);
    if (["PEMOHON", "WAKIL_SYARIKAT"].includes(b.roleId))
      fail(400, "Pilih peranan pegawai.");
    if (b.endsAt && new Date(b.endsAt) <= new Date(b.startsAt || Date.now()))
      fail(400, "Julat pelantikan tidak sah.");
    if (!(await db.department.findUnique({ where: { id: b.departmentId } })))
      fail(400, "Jabatan tidak sah.");
    reply.code(201);
    return inviteOfficer(s, b);
  });
  app.patch("/api/admin/users/:id/status", async (req) => {
    const s = await authorize(req, "users.manage");
    const target = id(req);
    if (target === s.userId)
      fail(400, "Tidak boleh mengubah status akaun sendiri.");
    const b = z
      .object({
        status: z.enum(["ACTIVE", "SUSPENDED"]),
        reason: z.string().min(5).max(500),
      })
      .parse(req.body);
    const mail = await db.$transaction((tx) =>
      withStaffAuthority(tx, s, "users.manage", async () => {
        await tx.user.update({ where: { id: target }, data: { status: b.status } });
        await tx.session.deleteMany({ where: { userId: target } });
        await tx.auditLog.create({ data: {
          actorId:s.userId, activeRole:s.activeRole, action:"ACCOUNT_STATUS_CHANGED", target,
          metadata:{reason:b.reason},
        } });
        return queueNotification(tx,target,"SECURITY","Status akaun berubah",`${b.status}: ${b.reason}`);
      }, { targets:[target] }));
    await dispatchMail(mail.id);
    return { ok: true };
  });
  app.post("/api/admin/users/:id/mfa-reset", async (req) => {
    const s = await authorize(req, "users.manage"),
      target = id(req);
    const { reason } = z
      .object({ reason: z.string().min(10).max(500) })
      .parse(req.body);
    if (target === s.userId) fail(403, "Pemulihan memerlukan pentadbir lain.");
    const mail = await db.$transaction((tx) =>
      withStaffAuthority(tx, s, "users.manage", async () => {
        await tx.mfaFactor.deleteMany({ where: { userId: target } });
        await tx.recoveryCode.deleteMany({ where: { userId: target } });
        await tx.session.deleteMany({ where: { userId: target } });
        await tx.auditLog.create({ data:{
          actorId:s.userId,activeRole:s.activeRole,action:"MFA_ADMIN_RESET",target,metadata:{reason},
        } });
        return queueNotification(tx,target,"SECURITY","MFA ditetapkan semula","Daftar faktor MFA baharu pada login seterusnya.");
      }, { targets:[target] }));
    await dispatchMail(mail.id);
    return { ok: true };
  });
  app.get("/api/admin/staff-training", async (req) => {
    await authorize(req,"roles.manage");
    return { enabled:trainingStaffingEnabled() };
  });
  app.post("/api/admin/users/:id/roles", async (req) => {
    const s = await authorize(req, "roles.manage"),
      userId = id(req);
    if (userId === s.userId) fail(403, "Pelantikan sendiri tidak dibenarkan.");
    const b = z
      .object({
        roleId: roleSchema,
        departmentId: z.string(),
        districtId: z.enum(["SPU", "SPT", "SPS"]).optional(),
        districtIds: z.array(z.enum(["SPU","SPT","SPS"])).min(1).max(3).optional(),
        appointmentKind: z.enum(["TEMPORARY","ACTING"]).optional(),
        reference: z.string().min(5).max(200),
        startsAt: z.iso.datetime(),
        endsAt: z.iso.datetime().optional(),
      })
      .parse(req.body);
    const { districtIds, appointmentKind, ...assignment } = b;
    const training = Boolean(appointmentKind || districtIds);
    if (training && !trainingStaffingEnabled()) fail(404,"Pelantikan latihan tidak tersedia.");
    if (districtIds && (b.districtId || new Set(districtIds).size !== districtIds.length))
      fail(400,"Pilih satu senarai daerah tanpa pendua.");
    const districts = districtIds ?? [b.districtId ?? null];
    if (training && (!appointmentKind || !b.endsAt || districts.includes(null) ||
      !["PIC_KAWASAN","PPSK","PERANCANG_BANDAR","KEJURUTERAAN","URUS_SETIA_JK","PEGAWAI_PENANDATANGAN"].includes(b.roleId)))
      fail(400,"Pelantikan latihan memerlukan peranan operasi, daerah dan tarikh tamat.");
    const startsAt = new Date(b.startsAt);
    const endsAt = b.endsAt ? new Date(b.endsAt) : null;
    if (endsAt && endsAt <= startsAt) fail(400,"Julat tarikh tidak sah.");
    if (!(await db.department.findUnique({where:{id:b.departmentId}}))) fail(400,"Jabatan tidak sah.");
    const { appointments, mail } = await db.$transaction((tx) =>
      withStaffAuthority(tx,s,"roles.manage",async ()=>{
        const user = await tx.user.findUniqueOrThrow({where:{id:userId}});
        if (user.kind !== "OFFICER" || ["PEMOHON","WAKIL_SYARIKAT"].includes(b.roleId))
          fail(400,"Pelantikan pegawai sahaja.");
        if (training && (!user.email.toLowerCase().endsWith("@example.test") ||
          !s.user.email.toLowerCase().endsWith("@example.test")))
          fail(404,"Pelantikan latihan tidak tersedia.");

        const appointments = [];
        for (const districtId of districts) {
          if (training || (syntheticPortalDatabase() && process.env.STAYLINK_SYNTHETIC_APPOINTMENT_CONFLICTS==="true")) {
            const overlap=await tx.userRoleAssignment.findFirst({where:{
              userId,roleId:b.roleId,status:"ACTIVE",
              ...(endsAt && {startsAt:{lt:endsAt}}),
              AND:[
                {OR:[{endsAt:null},{endsAt:{gt:startsAt}}]},
                ...(districtId ? [{OR:[{districtId:null},{districtId}]}] : []),
              ],
            },select:{id:true}});
            if (overlap) fail(409,"Pelantikan latihan bertindih dalam skop yang sama.");
          }
          const appointment=await tx.userRoleAssignment.create({data:{
            ...assignment,userId,districtId,startsAt,endsAt,authorizedBy:s.userId,appointmentKind,
          }});
          appointments.push(appointment);
          await tx.auditLog.create({data:{
            actorId:s.userId,activeRole:s.activeRole,action:"ROLE_ASSIGNED",target:appointment.id,
            metadata:{appointmentKind:appointment.appointmentKind,districtId},
          }});
          if(training) await queueStaffAppointment(tx,appointment,"START");
        }
        const mail = !training ? await queueNotification(tx,userId,"ROLE","Pelantikan peranan",`Peranan ${b.roleId} ditambah.`) : null;
        return { appointments, mail };
      },{targets:[userId]}));
    if (mail) await dispatchMail(mail.id);
    return training ? {appointments} : appointments[0];
  });
  app.delete("/api/admin/appointments/:id", async (req) => {
    const s = await authorize(req, "roles.manage");
    const a = await db.userRoleAssignment.findUniqueOrThrow({
      where: { id: id(req) },
    });
    if (a.userId === s.userId)
      fail(403, "Perubahan pelantikan sendiri tidak dibenarkan.");
    const mail = await db.$transaction((tx)=>
      withStaffAuthority(tx, s, "roles.manage", async () => {
      const revoked=await tx.userRoleAssignment.updateMany({
        where:{id:a.id,status:{not:"REVOKED"}},
        data:{status:"REVOKED",endsAt:new Date()},
      });
      if (!revoked.count) return null;
      await tx.session.deleteMany({where:{userId:a.userId}});
      await tx.auditLog.create({data:{
        actorId:s.userId,activeRole:s.activeRole,action:"ROLE_REVOKED",target:a.id,
      }});
      if (a.appointmentKind !== "STANDARD") {
        await queueStaffAppointment(tx,a,"REVOKE");
        return null;
      }
      return queueNotification(
      tx, a.userId,
      "ROLE",
      "Pelantikan ditamatkan",
      `Peranan ${a.roleId} ditamatkan.`,
      );
    }, { targets:[a.userId] }));
    if (mail) await dispatchMail(mail.id);
    return { ok: true };
  });
  app.get("/api/areas", async (req) => {
    const s = await authorize(req, "areas.read");
    const districts = scopedDistricts(s);
    return db.area.findMany({
      where: districts ? { districtId: { in: districts } } : {},
      include: {
        district: true,
        assignments: { orderBy: { createdAt: "desc" } },
      },
    });
  });
  app.get("/api/areas/pics", async (req) => {
    const s = await authorize(req, "areas.assign");
    const districts = scopedDistricts(s);
    const users = await db.user.findMany({
      where: { kind: "OFFICER", status: "ACTIVE" },
      include: { roles: true },
    });
    return users
      .filter((u) =>
        u.roles.some(
          (a) =>
            a.roleId === "PIC_KAWASAN" &&
            isCurrent(a) &&
            (!districts || !a.districtId || districts.includes(a.districtId)),
        ),
      )
      .map((u) => ({
        id: u.id,
        name: u.name,
        roles: u.roles.filter(
          (a) => a.roleId === "PIC_KAWASAN" && isCurrent(a),
        ),
      }));
  });
  app.post("/api/areas", async (req) => {
    const s = await authorize(req, "areas.write");
    const b = z
      .object({
        name: z.string().trim().min(3).max(100),
        districtId: z.enum(["SPU", "SPT", "SPS"]),
      })
      .parse(req.body);
    const districts = scopedDistricts(s);
    if (districts && !districts.includes(b.districtId))
      fail(403, "Di luar skop daerah.");
    return db.$transaction((tx) =>
      withStaffAuthority(tx, s, "areas.write", async () => {
        const area = await tx.area.create({ data:b });
        await tx.auditLog.create({ data:{actorId:s.userId,activeRole:s.activeRole,action:"AREA_CREATED",target:area.id} });
        return area;
      }, {scope:{district:b.districtId,allowGlobal:true}}));

  });
  app.post("/api/areas/assign", async (req) => {
    const s = await authorize(req, "areas.assign");
    return assignArea(
      s,
      z
        .object({
          areaId: z.string().uuid(),
          userId: z.string().uuid(),
          reason: z.string().trim().min(10).max(500),
        })
        .parse(req.body),
    );
  });
  app.get("/api/areas/:id/resolve", async (req) => {
    const s = await authorize(req, "areas.read");
    const area = await db.area.findUniqueOrThrow({ where: { id: id(req) } });
    const ds = scopedDistricts(s);
    if (ds && !ds.includes(area.districtId)) fail(403, "Di luar skop.");
    return resolvePic(area.id);
  });
  app.get("/api/templates", async (req) => {
    await authorize(req, "templates.write");
    return db.templateDefinition.findMany({
      include: { versions: { orderBy: { version: "desc" } } },
      orderBy: { name: "asc" },
    });
  });
  app.post("/api/templates", async (req) => {
    const s = await authorize(req, "templates.write");
    const b = z
      .object({
        name: z.string().min(3).max(150),
        category: z.string().refine((v) => templateCategories.includes(v)),
        content: z.string().min(5).max(50000),
      })
      .parse(req.body);
    return db.$transaction((tx) => withStaffAuthority(tx, s, "templates.write", async () => {
    const t = await tx.templateDefinition.create({
      data: {
        name: b.name,
        category: b.category,
        versions: {
          create: { version: 1, content: b.content, createdBy: s.userId },
        },
      },
    });
    await tx.auditLog.create({ data:{actorId:s.userId,activeRole:s.activeRole,action:"TEMPLATE_CREATED",target:t.id} });
    return t;
    }));

  });
  app.post("/api/templates/:id/versions", async (req) => {
    const s = await authorize(req, "templates.write");
    const templateId = id(req);
    const { content } = z
      .object({ content: z.string().min(5).max(50000) })
      .parse(req.body);
    return db.$transaction((tx) => withStaffAuthority(tx, s, "templates.write", async () => {
      await tx.$queryRaw`SELECT id FROM template_definitions WHERE id = ${templateId} FOR UPDATE`;
      const max = await tx.templateVersion.aggregate({
        where: { templateId },
        _max: { version: true },
      });
      const version = await tx.templateVersion.create({
        data: {
          templateId,
          version: (max._max.version || 0) + 1,
          content,
          createdBy: s.userId,
        },
      });
      await tx.auditLog.create({ data:{actorId:s.userId,activeRole:s.activeRole,action:"TEMPLATE_VERSION_CREATED",target:version.id} });
      return version;
    }));
  });
  app.get("/api/template-versions/:id/preview", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    await authorize(req, "templates.write");
    if (!syntheticPortalDatabase()) fail(404, "Pratonton latihan tidak tersedia.");
    const versionId = z.uuid().parse(id(req));
    const version = await db.templateVersion.findUnique({
      where: { id: versionId },
      select: { version: true, content: true, createdAt: true, template: { select: { name: true } } },
    });
    if (!version) fail(404, "Versi templat tidak ditemui.");
    try {
      const bytes = await unicodeTrainingPdf([
        "STAYLink MBSP — PRATONTON LATIHAN",
        `${version.template.name} · Versi ${version.version}`,
        "",
        version.content,
      ].join("\n"), version.createdAt.getTime(), "SYNTHETIC-TEMPLATE-PREVIEW-v1");
      return reply
        .header("Content-Disposition", `attachment; filename="staylink-templat-latihan-v${version.version}.pdf"`)
        .header("Content-Digest", trainingPdfDigest(bytes))
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox")
        .type("application/pdf").send(bytes);
    } catch (error) {
      if (error instanceof UnsupportedTrainingGlyph)
        fail(422, "Aksara belum disokong dalam PDF latihan. Kandungan asal kekal tersedia.");
      throw error;
    }
  });
  app.post("/api/template-versions/:id/activate", async (req) => {
    const s = await authorize(req, "templates.write");
    const versionId = id(req);
    const v = await db.templateVersion.findUniqueOrThrow({
      where: { id: versionId },
    });
    await db.$transaction((tx) => withStaffAuthority(tx,s,"templates.write",async () => {
      await tx.$queryRaw`SELECT id FROM template_definitions WHERE id = ${v.templateId} FOR UPDATE`;
      await tx.templateVersion.updateMany({
        where: { templateId: v.templateId, status: "ACTIVE" },
        data: { status: "ARCHIVED" },
      });
      await tx.templateVersion.update({
        where: { id: v.id },
        data: { status: "ACTIVE", activatedBy: s.userId },
      });
      await tx.auditLog.create({
        data: {
          actorId: s.userId,
          activeRole: s.activeRole,
          action: "TEMPLATE_ACTIVATED",
          target: v.id,
        },
      });
    }));
    return { ok: true };
  });
  app.get("/api/config/:scope", async (req) => {
    const scope = z
      .enum(["technical", "operations"])
      .parse((req.params as any).scope);
    await authorize(req, `config.${scope}`);
    return db.systemConfiguration.findMany({
      where: { key: { startsWith: `${scope}.` } },
      include: { versions: { orderBy: { createdAt: "desc" }, take: 10 } },
    });
  });
  app.post("/api/config/:scope", async (req) => {
    const scope = z
      .enum(["technical", "operations"])
      .parse((req.params as any).scope);
    const s = await authorize(req, `config.${scope}`);
    const b = z
      .object({
        key: z.string().regex(/^[a-z][a-z0-9_.]{2,60}$/),
        value: z.union([z.string().max(1000), z.number(), z.boolean()]),
        reason: z.string().min(5).max(500),
      })
      .parse(req.body);
    const uploadCategory = scope === "technical" ? uploadCategoryForKey(b.key) : undefined;
    if (uploadCategory && (typeof b.value !== "number" || !Number.isInteger(b.value) ||
      b.value < 1 || b.value > UPLOAD_CATEGORIES[uploadCategory].ceilingMiB))
      fail(400, `Had ${uploadCategory} mesti nombor bulat 1 hingga ${UPLOAD_CATEGORIES[uploadCategory].ceilingMiB} MiB.`);
    const key = `${scope}.${b.key}`;
    await db.$transaction((tx) => withStaffAuthority(tx,s,`config.${scope}`,async () => {
      await tx.systemConfiguration.upsert({
        where: { key },
        create: { key, value: b.value },
        update: { value: b.value },
      });
      await tx.configurationVersion.create({
        data: { key, value: b.value, changedBy: s.userId, reason: b.reason },
      });
      await tx.auditLog.create({
        data: {
          actorId: s.userId,
          activeRole: s.activeRole,
          action: "CONFIG_CHANGED",
          target: key,
        },
      });
    }));
    return { ok: true };
  });
  app.get("/api/audit", async (req) => {
    const s = await session(req);
    if (s.activeRole === "PENTADBIR_ICT") {
      await authorize(req, "audit.all");
      await audit(s.userId, s.activeRole, "AUDIT_READ");
      return db.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 100,
      });
    }
    await authorize(req, "audit.operations");
    const areas = await db.area.findMany();
    const assignments = await db.areaAssignment.findMany({
      where: { assignedBy: s.userId },
    });
    return db.auditLog.findMany({
      where: {
        OR: [
          { actorId: s.userId },
          {
            action: "AREA_REASSIGNED",
            target: {
              in: assignments
                .map((a) => a.areaId)
                .filter((v) => areas.some((a) => a.id === v)),
            },
          },
        ],
      },
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  });
  app.get("/api/admin/services", async (req) => {
    await authorize(req, "services.read");
    await db.$queryRaw`SELECT 1`;
    return {
      database: "CONNECTED",
      email: await db.emailDeliveryLog.groupBy({
        by: ["status"],
        _count: true,
      }),
      integrations: {
        AI: "NOT_CONFIGURED",
        MBSPPay: "NOT_CONFIGURED",
        GIS: "NOT_CONFIGURED",
        SSO: "NOT_CONFIGURED",
        digitalSignature: "NOT_CONFIGURED",
      },
    };
  });
}
