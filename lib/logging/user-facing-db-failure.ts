import { dbErrorCode } from "@/lib/logging/error-class";

export type DbFailureClass = "permission" | "busy" | "conflict" | "invalid" | "generic";

const BUSY = new Set(["40001", "40P01", "55P03", "57014"]);
const CONFLICT = new Set(["23503", "23505", "23P01"]);
const INVALID = new Set(["23502", "23514"]);

export function classifyDbFailure(code: string): DbFailureClass {
  if (code === "42501") return "permission";
  if (BUSY.has(code)) return "busy";
  if (CONFLICT.has(code)) return "conflict";
  if (INVALID.has(code)) return "invalid";
  return "generic";
}

export function userFacingDbFailure(what: string, error: unknown, event: string): string {
  const code = dbErrorCode(error);
  console.error(JSON.stringify({ event, code, timestamp: new Date().toISOString() }));
  switch (classifyDbFailure(code)) {
    case "permission":
      return `You do not have permission to ${what}.`;
    case "busy":
      return `Could not ${what} because the record is busy. Try again.`;
    case "conflict":
      return `Could not ${what} because the change conflicts with existing records.`;
    case "invalid":
      return `Could not ${what} because a value could not be accepted. Check the values and try again.`;
    case "generic":
    default:
      return `Could not ${what}. Try again, and contact support if it keeps happening.`;
  }
}
