import "server-only";
import { hasRequiredEventScopes } from "../destination-scopes";
import type { ClaimedJob, JobResult } from "./job-result";
import type { ConnectionAuthRow, ConnectionStore, TokenManager } from "./token-manager";

export type SyncOperationContext = {
  job: ClaimedJob;
  accessToken: string;
  connection: ConnectionAuthRow;
};

export type SyncOperations = Partial<Record<ClaimedJob["opType"], (ctx: SyncOperationContext) => Promise<JobResult>>>;

export type HandlerDeps = {
  store: ConnectionStore;
  tokenManager: TokenManager;
  isStudioOutboundEnabled: (studioId: string) => Promise<boolean>;
  operations: SyncOperations;
  now?: () => number;
};

function classifyConnectionEligibility(conn: ConnectionAuthRow, job: ClaimedJob): JobResult | null {
  if (conn.id !== job.connectionId || conn.studioId !== job.studioId) {
    return { code: "retry_ineligible", errorCode: "connection_tenant_mismatch" };
  }
  if (conn.connectionStatus === "reconnect_required" || conn.connectionStatus === "revoked") {
    return { code: "terminal_reconnect_required", errorCode: `connection_${conn.connectionStatus}` };
  }
  if (!hasRequiredEventScopes(conn.destinationMode, conn.grantedScopes)) {
    return { code: "terminal_insufficient_scope", errorCode: "missing_destination_scope" };
  }
  if (conn.connectionStatus !== "connected" || !conn.isStudioCalendarOwner) {
    return { code: "retry_ineligible", errorCode: "connection_not_eligible" };
  }
  if (!conn.writeCalendarId) {
    return { code: "retry_ineligible", errorCode: "missing_write_calendar" };
  }
  return null;
}

async function checkEligibleAndEnabled(conn: ConnectionAuthRow, job: ClaimedJob, deps: HandlerDeps): Promise<JobResult | null> {
  const ineligible = classifyConnectionEligibility(conn, job);
  if (ineligible) return ineligible;
  if (!(await deps.isStudioOutboundEnabled(job.studioId))) {
    return { code: "retry_ineligible", errorCode: "outbound_flag_off" };
  }
  return null;
}

export async function handleCalendarSyncJob(job: ClaimedJob, deps: HandlerDeps): Promise<JobResult> {
  const conn = await deps.store.loadConnection(job.connectionId, job.studioId);
  if (!conn) return { code: "retry_ineligible", errorCode: "connection_missing" };
  const preGate = await checkEligibleAndEnabled(conn, job, deps);
  if (preGate) return preGate;

  const token = await deps.tokenManager.ensureAccessToken(job.connectionId, job.studioId);
  if (!token.ok) {
    if (token.kind === "reconnect_required") {
      return { code: "terminal_reconnect_required", errorCode: token.code };
    }
    if (token.kind === "insufficient_scope") {
      return { code: "terminal_insufficient_scope", errorCode: token.code };
    }
    return { code: "retry_transient", errorCode: token.code, retryAfterSeconds: token.retryAfterSeconds };
  }

  const current = token.connection;
  const postGate = await checkEligibleAndEnabled(current, job, deps);
  if (postGate) return postGate;

  const op = deps.operations[job.opType];
  if (!op) {
    return { code: "retry_ineligible", errorCode: "operation_not_implemented" };
  }
  return op({ job, accessToken: token.accessToken, connection: current });
}
