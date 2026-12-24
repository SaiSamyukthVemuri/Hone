import "server-only";
import { createHash } from "node:crypto";

export function notificationsViewer(studioId: string, practitionerId: string): string {
  return createHash("sha256").update(`notifications-viewer:${studioId}:${practitionerId}`).digest("hex").slice(0, 16);
}
