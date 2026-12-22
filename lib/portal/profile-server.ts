import "server-only";
import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin-server";
import type { PortalSession } from "./session";
import { editableKeys, type Profile } from "./profile";

export function profileRevision(session: PortalSession, expected: Record<string, string | null>) {
  return createHash("sha256").update(JSON.stringify([session.id, expected])).digest("hex");
}

export async function readProfile(session: PortalSession) {
  const { data, error } = await createAdminClient().from("clients")
    .select("name, preferred_name, pronouns, address, emergency_contact_name, emergency_contact_phone, date_of_birth, phone, email")
    .eq("studio_id", session.studioId).eq("id", session.clientId)
    .is("archived_at", null).maybeSingle<Profile>();
  if (error || !data) return null;
  const expected = Object.fromEntries(editableKeys.map(key => [key, data[key]]));
  const revision = profileRevision(session, expected);
  return { data, revision, expected };
}
