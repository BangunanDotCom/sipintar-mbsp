import { randomUUID } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { z } from "zod";
import { isCurrent } from "../../../packages/shared/src/index.js";
import { session } from "./auth.js";
import { staffAuthorityChanged } from "./staff-mutation-authority.js";
import type { AuthSession } from "./auth-repository.js";
import { syntheticAuth, syntheticStore } from "./synthetic-store/registry.js";

export const authorityDenialActions = {
  K21: "SYNTHETIC_K21_DENIED",
  K22: "SYNTHETIC_K22_DENIED",
} as const;
type Family = keyof typeof authorityDenialActions;
type Classification =
  | "SAME_ACTOR" | "ROLE_FORBIDDEN" | "REVIEW_REQUIRED" | "OPEN_RECOLLECTION"
  | "STATE_CONFLICT" | "OBJECT_UNAVAILABLE";

const operations = {
  K21: z.enum(["PROPOSE", "REVIEW", "APPROVE", "REJECT"]),
  K22: z.enum(["REQUEST_EXCEPTIONAL_REOPEN", "REVIEW_EXCEPTIONAL_REOPEN",
    "APPROVE_EXCEPTIONAL_REOPEN", "REJECT_EXCEPTIONAL_REOPEN"]),
};
const requestInputs = z.object({ action: z.unknown(), reason: z.unknown().optional() });
const caseInput = z.object({ id: z.uuid() });
const recorded = new WeakMap<FastifyRequest, Promise<void>>();

export function denyAuthority(statusCode: number, message: string, classification: Classification): never {
  throw Object.assign(new Error(message), { statusCode, authorityDenial: classification });
}

function statusOf(error: unknown) {
  if (error instanceof z.ZodError) return 400;
  if (error instanceof Error && "statusCode" in error) return error.statusCode;
}

function appointmentContext(actor: AuthSession, district: string | undefined, now: Date) {
  const selected = actor.user.roles.filter((item) => item.roleId === actor.activeRole);
  const relevant = selected.filter((item) => item.districtId === district);
  return relevant.find((item) => isCurrent(item, now)) ??
    selected.find((item) => isCurrent(item, now)) ??
    relevant.sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())[0] ??
    selected.sort((a, b) => b.startsAt.getTime() - a.startsAt.getTime())[0];
}

function classificationOf(
  error: unknown, status: unknown, actor: AuthSession, appointment: ReturnType<typeof appointmentContext>,
  district: string | undefined, operation: string, reason: unknown, now: Date,
) {
  if (error instanceof Error && "authorityDenial" in error) return error.authorityDenial;
  if (status === 400) {
    if (operation === "REQUEST_EXCEPTIONAL_REOPEN" && (typeof reason !== "string" || reason.trim().length < 30)) {
      return "JUSTIFICATION_REQUIRED";
    }
    return "INVALID_INPUT";
  }
  if (status === 404) {
    if (district && appointment && isCurrent(appointment, now) && appointment.districtId !== district)
      return "APPOINTMENT_OUTSIDE_DISTRICT";
    return "OBJECT_OR_SCOPE_UNAVAILABLE";
  }
  if (status === 409) return "STATE_CONFLICT";
  if (!actor.mfaVerified && actor.user.kind === "OFFICER") return "MFA_REQUIRED";
  if (appointment?.status === "REVOKED") return "APPOINTMENT_REVOKED";
  if (appointment?.endsAt && appointment.endsAt <= now) return "APPOINTMENT_EXPIRED";
  if (actor.activeRole && (!appointment || !isCurrent(appointment, now))) return "APPOINTMENT_NOT_CURRENT";
  if (error instanceof Error && error.message === staffAuthorityChanged) return "AUTHORITY_CHANGED";
  return "ACCESS_FORBIDDEN";
}

export async function withAuthorityDenialAudit<T>(
  req: FastifyRequest,
  family: Family,
  district: string | undefined,
  operation: (observe: (actor: AuthSession) => void) => Promise<T>,
): Promise<T> {
  let actor: AuthSession | undefined;
  try {
    return await operation((observed) => { actor = observed; });
  } catch (error) {
    const status = statusOf(error);
    if (status === 400 || status === 403 || status === 404 || status === 409) {
      const body = requestInputs.safeParse(req.body);
      const attempted = operations[family].safeParse(body.data?.action);
      const target = caseInput.safeParse(req.params);
      if (attempted.success && target.success) {
        // Application retries share the request object. A new HTTP attempt gets a new ID.
        let pending = recorded.get(req);
        if (!pending) {
          const requestId = randomUUID();
          const store = syntheticStore();
          pending = (async () => {
            if (!actor) {
              // Some validation failures precede the handler's session load.
              // Recheck cookie, account and CSRF without requiring step-up again.
              try {
                actor = await session(req, false, syntheticAuth());
              } catch (authError) {
                if ([401, 403].includes(Number(statusOf(authError)))) return;
                throw authError;
              }
            }
            const authenticated = actor;
            const now = new Date();
            const appointment = appointmentContext(authenticated, district, now);
            await store.transaction((tx) => tx.audit.append({
              id: requestId,
              actorId: authenticated.userId,
              activeRole: authenticated.activeRole,
              action: authorityDenialActions[family],
              target: target.data.id,
              outcome: "DENIED",
              metadata: {
                action: attempted.data,
                requestId,
                status,
                classification: classificationOf(error, status, authenticated, appointment, district, attempted.data, body.data?.reason, now),
                appointment: appointment ? {
                  district: appointment.districtId,
                  status: appointment.status,
                  startsAt: appointment.startsAt.toISOString(),
                  endsAt: appointment.endsAt?.toISOString() ?? null,
                } : null,
              },
            }));
          })().catch(() => {
            req.log.error({
              code: "AUTHORITY_DENIAL_AUDIT_FAILED", requestId, family, provider: store.provider,
            }, "Audit penolakan kuasa latihan tidak dapat disimpan");
          });
          recorded.set(req, pending);
        }
        await pending;
      }
    }
    throw error;
  }
}
