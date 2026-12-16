import { trainingCaseTransfersEnabled } from "../synthetic-review-routing.js";
import { oracleTrainingRemindersEnabled } from "../oracle-lab/training-reminders.js";
import { createOracleSyntheticAnalytics } from "./synthetic-analytics.js";
import { createOracleTrainingReminders } from "./training-reminders.js";
import { companyInvitationRoutes } from "../company-invitations.js";
import { oracleDelegationRoutes } from "./delegation-routes.js";
import { completionConfig } from "../oracle-lab/synthetic-portal-completion.js";
import {
  assertOracleCompletionMigration,
  oracleCompletionEnabled,
} from "./completion-gate.js";
import { createOracleCompletionRuntime } from "./completion-runtime.js";
import { createOracleAdmin } from "./admin.js";
import { createOracleDashboard } from "./dashboard.js";
import { createOracleApplicantRepository } from "./applicants.js";
import { createOracleSyntheticPortal } from "./synthetic-portal.js";
import { loadSyntheticOwnerPolicy } from "../synthetic-owner-policy.js";
import { registerSyntheticPortal } from "../oracle-lab/synthetic-portal.js";
import type { FastifyInstance } from "fastify";
import type { DatabaseRepositories } from "../database-provider.js";
import { createOracleAuthRepository } from "./auth.js";
import { createOracleCompanyInvitationRepository } from "./company-invitations.js";
import { createOracleDraftRepository } from "./drafts.js";
import { createOracleManagementRepository } from "./management.js";
import type { OraclePool } from "./pool.js";
import { oracleLabSyntheticPortal } from "../synthetic-portal-gate.js";
import { syntheticPortalRoutes } from "../synthetic-portal.js";
import { oracleSyntheticStore } from "../synthetic-store/oracle.js";
import { useSyntheticStore } from "../synthetic-store/registry.js";

export type OracleLabRepositories = DatabaseRepositories & {
  registerDelegationLab(app: FastifyInstance): Promise<void>;
  /**
   * Retired: the pre-K05 Oracle lab portal (oracle-lab/*, oracle/synthetic-*.ts).
   * Kept for history and its own tests; buildOracleLabApp no longer calls it.
   */
  registerSyntheticLab(app: FastifyInstance): Promise<void>;
  /** The RC synthetic portal routes on the Oracle synthetic store and session repository. */
  registerSyntheticPortal(app: FastifyInstance): Promise<void>;
  checkConnection(): Promise<void>;
  training(): { review: boolean; completion: boolean; reminders: boolean };
};

export function createOracleRepositories(
  pool: OraclePool,
): OracleLabRepositories {
  if (pool.purpose !== "runtime")
    throw Error("API Oracle memerlukan akaun runtime makmal.");
  const auth = createOracleAuthRepository(pool);
  const companyInvitations = createOracleCompanyInvitationRepository(pool);
  return {
    auth,
    admin: createOracleAdmin(pool),
    applicants: createOracleApplicantRepository(pool),
    dashboard: createOracleDashboard(pool),
    async checkConnection() {
      await pool.use(async (connection) => {
        await connection.execute("SELECT 1 FROM DUAL");
      });
    },
    companyInvitations,
    drafts: createOracleDraftRepository(pool),
    management: createOracleManagementRepository(pool),
    training() {
      const policy =
        process.env.STAYLINK_ORACLE_LAB_SYNTHETIC === "true"
          ? loadSyntheticOwnerPolicy()
          : null;
      const review = policy?.config.review.enabled === true;
      return {
        review,
        caseTransfers: review && trainingCaseTransfersEnabled(),
        reminders: review && oracleTrainingRemindersEnabled(),
        completion:
          review &&
          policy?.config.billing.mode === "MOCK" &&
          oracleCompletionEnabled(),
      };
    },
    async registerDelegationLab(app) {
      await oracleDelegationRoutes(app, pool, auth);
      await companyInvitationRoutes(app, companyInvitations, auth);
    },
    async registerSyntheticPortal(app) {
      if (!oracleLabSyntheticPortal()) return;
      if (!loadSyntheticOwnerPolicy()) throw Error("Polisi Oracle sintetik tidak sah.");
      if (oracleCompletionEnabled() || oracleTrainingRemindersEnabled())
        await assertOracleCompletionMigration(pool);
      // One provider per process: business modules, route transactions and
      // authorize()/session()/applicant() all use the Oracle runtime pool now.
      useSyntheticStore(oracleSyntheticStore(pool), auth);
      await syntheticPortalRoutes(app);
    },
    async registerSyntheticLab(app) {
      if (
        process.env.NODE_ENV !== "test" ||
        process.env.STAYLINK_ORACLE_LAB_SYNTHETIC !== "true"
      )
        return;
      const owner = loadSyntheticOwnerPolicy();
      if (!owner) throw Error("Polisi Oracle sintetik tidak sah.");
      const { portal, reviews, capture } = createOracleSyntheticPortal(pool);
      const config =
        owner.config.review.enabled &&
        owner.config.billing.mode === "MOCK" &&
        oracleCompletionEnabled()
          ? completionConfig()
          : null;
      const reminders = oracleTrainingRemindersEnabled();
      if (config || reminders)
        await assertOracleCompletionMigration(pool);
      await registerSyntheticPortal(
        app,
        owner,
        auth,
        portal,
        reviews,
        capture,
        config
          ? { config, repository: createOracleCompletionRuntime(pool) }
          : undefined,
        {
          analytics: createOracleSyntheticAnalytics(pool),
          reminders: createOracleTrainingReminders(pool).repository,
        },
      );
    },
  };
}
