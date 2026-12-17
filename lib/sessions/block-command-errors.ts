import "server-only";

import { dbErrorCode } from "@/lib/logging/error-class";
import { reportChartSaveFailure } from "@/lib/sessions/chart-save-signal";

export type RpcError = {
  message?: string | null;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
};

export const GENERIC_BLOCK_COMMAND_ERROR =
  "Could not save these treatment details. Please reload the session and try again.";

const KNOWN: ReadonlyArray<{ raised: string; safe: string }> = [
  {
    raised: "An authenticated practitioner is required.",
    safe: "Please sign in again to continue.",
  },
  {
    raised: "Inactive practitioners cannot remove blocks.",
    safe: "Inactive practitioners cannot delete blocks.",
  },
  {
    raised: "Session not found or not writable by this practitioner.",
    safe: "That session could not be found for this client.",
  },
  {
    raised: "Session does not belong to that client.",
    safe: "That session could not be found for this client.",
  },
  {
    raised: "Block does not belong to this session.",
    safe: "That settings block could not be found in this session.",
  },
  {
    raised: "Entry does not belong to this block.",
    safe: "That pass could not be found in this treatment area.",
  },
  {
    raised: "Unsupported block field.",
    safe: "Some of those settings could not be saved. Please reload and try again.",
  },
  {
    raised: "stale_block_version",
    safe:
      "This settings block was changed elsewhere. Reload the session and re-apply your edit.",
  },
  {
    raised: "finalized",
    safe: "This record is finalized and can no longer be edited.",
  },
];

export function mapBlockCommandError(
  error: RpcError | null | undefined,
  logUnknown: (code: string) => void = defaultLog,
): string {
  const raw = (error?.message ?? "").trim();
  if (!raw) {
    logUnknown("empty_rpc_error");
    return GENERIC_BLOCK_COMMAND_ERROR;
  }

  for (const k of KNOWN) {
    if (raw.includes(k.raised)) return k.safe;
  }

  logUnknown(dbErrorCode(error));
  return GENERIC_BLOCK_COMMAND_ERROR;
}

function defaultLog(code: string): void {
  console.error("[block-command] unmapped RPC failure:", code);
  reportChartSaveFailure(code);
}

export function isStaleBlockVersion(error: RpcError | null | undefined): boolean {
  return (error?.message ?? "").includes("stale_block_version");
}
