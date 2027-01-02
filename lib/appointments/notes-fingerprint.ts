import "server-only";
import { createHash } from "node:crypto";

export function notesFingerprint(notes: string | null): string {
  return createHash("md5").update(notes ?? "", "utf8").digest("hex");
}
