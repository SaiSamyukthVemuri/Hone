import "server-only";
import { createHash } from "node:crypto";
import type { PortalSession } from "./session";

type Owner = Pick<PortalSession, "studioId" | "clientId">;

// Security: names whose page was rendered; it can only refuse a request, never select a client.
export function portalPageOwner(owner: Owner): string {
  return createHash("sha256")
    .update(JSON.stringify(["portal-page-owner-v1", owner.studioId, owner.clientId]))
    .digest("hex");
}
