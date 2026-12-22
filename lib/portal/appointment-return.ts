import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { PortalSession } from "./session";

type Current = Pick<PortalSession, "id" | "studioId" | "clientId">;

// Security: session comparison can only refuse access.
function binding(session: Current, nonce: string) {
  return createHash("sha256")
    .update(JSON.stringify(["appointment-return-v1", nonce, session.id, session.studioId, session.clientId]))
    .digest();
}

export function appointmentReturn(session: Current): string {
  const nonce = randomBytes(16).toString("hex");
  return nonce + "." + binding(session, nonce).toString("hex");
}

export function matchesAppointmentReturn(session: Current, value: string | string[]): boolean {
  if (typeof value !== "string" || !/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(value)) return false;
  return timingSafeEqual(binding(session, value.slice(0, 32)), Buffer.from(value.slice(33), "hex"));
}
