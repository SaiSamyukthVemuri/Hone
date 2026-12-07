import "server-only";
import { CALENDAR_DISCOVERY_SCOPE } from "./config";
import { hasRequiredEventScopes } from "./destination-scopes";

export type ConnectionReadiness =
  | "disconnected"
  | "error"
  | "reconnect_required"
  | "connected_no_destination"
  | "dedicated_permission_required"
  | "dedicated_provisioning_pending"
  | "existing_permission_required"
  | "existing_selection_pending"
  | "needs_attention"
  | "outbound_scope_ready";

export type ReadinessInput = {
  connectionStatus: "disconnected" | "connected" | "reconnect_required" | "revoked" | "error";
  grantedScopes: string[];
  hasUsableRefreshToken: boolean;
  isStudioCalendarOwner: boolean;
  writeCalendarId: string | null;
  destinationMode: string | null;
  appCreatedCalendarId?: string | null;
  destinationOwnershipValidatedAt?: string | null;
  provisioningAmbiguousAt?: string | null;
};

export function deriveConnectionReadiness(input: ReadinessInput): ConnectionReadiness {
  const s = input.connectionStatus;
  if (s === "disconnected") return "disconnected";
  if (s === "error") return "error";
  if (s === "reconnect_required" || s === "revoked") return "reconnect_required";

  if (!input.hasUsableRefreshToken) return "reconnect_required";
  if (!input.grantedScopes.includes(CALENDAR_DISCOVERY_SCOPE)) return "reconnect_required";

  if (input.provisioningAmbiguousAt) return "needs_attention";

  const mode = input.destinationMode;
  if (mode == null) return "connected_no_destination";

  const hasScope = hasRequiredEventScopes(mode, input.grantedScopes);
  const isReadyTarget = input.isStudioCalendarOwner && !!input.writeCalendarId;

  if (mode === "dedicated_app_created") {
    if (!hasScope) return "dedicated_permission_required";
    if (!input.appCreatedCalendarId) return "dedicated_provisioning_pending";
    if (isReadyTarget) return "outbound_scope_ready";
    return "dedicated_provisioning_pending";
  }

  if (mode === "existing_owned") {
    if (!hasScope) return "existing_permission_required";
    if (!input.destinationOwnershipValidatedAt || !input.writeCalendarId) {
      return "existing_selection_pending";
    }
    if (isReadyTarget) return "outbound_scope_ready";
    return "existing_selection_pending";
  }

  return "connected_no_destination";
}

export function readinessNeedsEventScope(r: ConnectionReadiness): boolean {
  return r === "dedicated_permission_required" || r === "existing_permission_required";
}

export function readinessIsOutboundReady(r: ConnectionReadiness): boolean {
  return r === "outbound_scope_ready";
}

export function readinessNeedsDestinationSetup(r: ConnectionReadiness): boolean {
  return r === "dedicated_provisioning_pending" || r === "existing_selection_pending";
}
