import "server-only";

const CLIENT_RECORDED_RECEIPTS_ENV = "HONE_CLIENT_RECORDED_RECEIPTS_ENABLED";

// Constraint: off by default, so releasing this code sends or shows a client nothing until an operator turns it on.
export function clientRecordedReceiptsEnabled(): boolean {
  return process.env[CLIENT_RECORDED_RECEIPTS_ENV] === "true";
}
