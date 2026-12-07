import "server-only";
import { createHash, randomBytes } from "node:crypto";

const RAW_TOKEN_BYTES = 32;

export function generateCalendarFeedToken(): string {
  return randomBytes(RAW_TOKEN_BYTES).toString("base64url");
}

export function hashCalendarFeedToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}
