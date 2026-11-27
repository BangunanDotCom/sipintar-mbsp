import { Prisma } from "@prisma/client";
import { fail } from "./auth.js";

export type StaffOperator = {
  id: string;
  userId: string;
  activeRole: string | null;
  csrfHash: string;
};

export type StaffMutationOptions = { targets?: string[]; district?: string };
export const staffAuthorityChanged =
  "Kuasa atau sesi pegawai sudah berubah. Muat semula halaman.";

export async function withStaffAuthority<T>(
  tx: Prisma.TransactionClient,
  operator: StaffOperator,
  permission: string,
  mutate: () => Promise<T>,
  options: StaffMutationOptions = {},
) {
  const { id, userId, activeRole, csrfHash } = operator;
  const ids = [...new Set([userId, ...(options.targets ?? [])])];
  await tx.$queryRaw`SELECT id FROM users
    WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR NO KEY UPDATE`;
  await tx.$queryRaw`SELECT id FROM user_role_assignments
    WHERE "userId"=${userId} AND "roleId"=${activeRole} ORDER BY id FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM sessions WHERE id=${id} FOR SHARE`;

  const requireAuthority = async () => {
    const district = options.district
      ? Prisma.sql`AND (a."districtId" IS NULL OR a."districtId"=${options.district})`
      : Prisma.empty;
    const [result] = await tx.$queryRaw<{ allowed: boolean }[]>`
      WITH now AS MATERIALIZED (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS instant)
      SELECT EXISTS (
        SELECT 1 FROM sessions s JOIN users u ON u.id=s."userId"
        JOIN user_role_assignments a ON a."userId"=u.id AND a."roleId"=s."activeRole"
        JOIN permissions p ON p."roleId"=a."roleId" AND p.action=${permission}
        CROSS JOIN now
        WHERE s.id=${id} AND s."userId"=${userId}
          AND s."activeRole"=${activeRole} AND s."csrfHash"=${csrfHash}
          AND s."mfaVerified" AND s."expiresAt">now.instant
          AND u.kind='OFFICER' AND u.status='ACTIVE' AND u."emailVerified"
          AND a.status='ACTIVE' AND a."startsAt"<=now.instant
          AND (a."endsAt" IS NULL OR a."endsAt">now.instant)
          ${district}
      ) AS allowed`;
    if (!result?.allowed) fail(403, staffAuthorityChanged);
  };
  await requireAuthority();
  const result = await mutate();
  await requireAuthority();
  return result;
}
