import { createClient } from "@supabase/supabase-js";
import { afterAll, expect, it, vi } from "vitest";
import { E2E_SERVICE_ROLE_KEY, E2E_SUPABASE_URL } from "@/e2e/helpers/local-env";
import { getPortalIdentity } from "@/lib/portal/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { adminQuery, closePool, seedStudio } from "./helpers/harness";

vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
afterAll(closePool);

it("embeds only the active client's own studio through the local API", async () => {
  const options = { verifiedPaymentJurisdiction: false, frontDesk: false };
  const home = await seedStudio("portal-home", options);
  const other = await seedStudio("portal-other", options);
  const db = createClient(E2E_SUPABASE_URL, E2E_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  vi.mocked(createAdminClient).mockReturnValue(db);

  expect(await getPortalIdentity(home.studioId, home.clientId)).toMatchObject({
    client: { id: home.clientId, studioId: home.studioId },
    studio: { id: home.studioId, name: "Harness portal-home" },
  });
  expect(await getPortalIdentity(other.studioId, home.clientId)).toBeNull();
  await adminQuery("update public.clients set archived_at = now() where studio_id = $1 and id = $2", [
    home.studioId, home.clientId,
  ]);
  expect(await getPortalIdentity(home.studioId, home.clientId)).toBeNull();
});
