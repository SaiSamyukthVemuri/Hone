// Real server actions run against the local stack as the signed-in owner. Nothing leaves the host.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { adminQuery } from "./harness";
import { restAs } from "./rest-as";

if (typeof (globalThis as { WebSocket?: unknown }).WebSocket === "undefined") {
  (globalThis as { WebSocket?: unknown }).WebSocket = class WebSocketStub {};
}
export const signedIn: { userId: string; studioId: string } = { userId: "", studioId: "" };
export const serviceClient = (): SupabaseClient =>
  createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
export const userClient = () => restAs(signedIn.userId);
export async function currentPractitioner() {
  const practitioner = (await adminQuery(`select * from public.practitioners where user_id = $1 and studio_id = $2`, [signedIn.userId, signedIn.studioId])).rows[0];
  const studio = (await adminQuery(`select * from public.studios where id = $1`, [signedIn.studioId])).rows[0];
  return { practitioner, studio };
}
export const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
