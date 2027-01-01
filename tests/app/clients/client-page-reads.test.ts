import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import EditClientPage from "@/app/(app)/clients/[id]/edit/page";
import PrintPage from "@/app/(app)/clients/[id]/clinical-notes/print/page";
import { getClientById } from "@/lib/supabase/queries";

vi.mock("next/navigation", () => ({
  useRouter: () => ({}),
  notFound: () => { throw new Error("not found"); },
}));
vi.mock("@/app/(app)/clients/[id]/actions", () => ({
  updateClientAction: vi.fn(), archiveClientAction: vi.fn(), unarchiveClientAction: vi.fn(),
}));
vi.mock("@/app/(app)/clients/[id]/legal-identity-actions", () => ({ saveLegalIdentityAction: vi.fn() }));
vi.mock("@/lib/supabase/queries", async (original) => ({
  ...await original<typeof import("@/lib/supabase/queries")>(),
  requirePractitionerWithStudio: async () => ({ studio: { id: "studio-a", name: "Studio" } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));

const client = {
  id: "c1", studio_id: "studio-a", name: "Stored Name", preferred_name: "Fern",
  archived_at: "2026-01-01", email: "fern@example.test",
};
const props = { params: Promise.resolve({ id: client.id }) };
const consultationDate = "2026-03-08T00:15:00+14:00";
const reads: string[] = [];
let clientResponse: Response;

async function respond(url: URL) {
  const table = url.pathname.split("/").at(-1) ?? "";
  const query = url.searchParams;
  reads.push(table === "practitioners" && query.get("id") === "in.(p1)" ? "author" : table);
  switch (table) {
    case "clients":
      if (query.get("studio_id") !== "eq.studio-a" || query.get("id") !== "eq.c1") {
        return Response.json({ code: "PGRST100", message: "Wrong client scope" }, { status: 400 });
      }
      return query.has("archived_at") ? Response.json([]) : clientResponse.clone();
    case "client_legal_identities":
      return Response.json([{ client_id: "c1", legal_given_name: "Legal Name" }]);
    case "client_clinical_notes":
      if (query.has("supersedes_note_id")) return Response.json([]);
      return Response.json([{
        id: "note", body: query.get("kind") === "eq.consultation" ? "Consult text" : "Analysis text",
        practitioner_id: "p1", areas: [],
        occurred_at: query.get("kind") === "eq.consultation" ? consultationDate : "invalid",
      }]);
    case "practitioners":
      return Response.json([{ id: "p1", display_name: "Pat", active: true }]);
    case "sessions":
      return Response.json([{ id: "visit" }]);
    default:
      return Response.json({ message: `Unexpected read of ${table}` }, { status: 400 });
  }
}

const db = createClient("https://fixture.test", "fixture", {
  auth: { autoRefreshToken: false, persistSession: false },
  global: { fetch: (input) => respond(new URL(String(input))) },
});

beforeEach(() => {
  reads.length = 0;
  clientResponse = Response.json([client]);
});

it("edits an archived client with stored, preferred and legal names without loading the profile", async () => {
  const html = renderToStaticMarkup(await EditClientPage(props));
  expect(html).toContain("Unarchive client");
  expect(html).toContain('value="Stored Name"');
  expect(html).toContain('value="Fern"');
  expect(html).toContain('value="fern@example.test"');
  expect(html).toContain('value="Legal Name"');
  expect(reads).toEqual(["clients", "client_legal_identities"]);
});

it("prints both note kinds with their author and the preferred name without loading the profile", async () => {
  const html = renderToStaticMarkup(await PrintPage(props));
  expect(html).toContain("Clinical notes: Fern");
  expect(html).toContain("Consult text");
  expect(html).toContain("Analysis text");
  expect(html).toContain("Pat");
  expect(reads.filter((r) => r !== "client_clinical_notes" && r !== "author")).toEqual(["clients"]);
});

it("prints the local consultation date and leaves an invalid analysis date blank", async () => {
  const html = renderToStaticMarkup(await PrintPage(props));
  const date = new Date(consultationDate).toLocaleDateString(undefined, {
    year: "numeric", month: "long", day: "numeric",
  });
  const text = html.replace(/<[^>]+>/g, " ").replace(/ +/g, " ");
  expect(text).toContain(`Consultation notes ${date} Pat Consult text`);
  expect(text).toContain("Skin &amp; hair analysis Pat Analysis text");
});

describe.each([
  { name: "edit", page: EditClientPage },
  { name: "print", page: PrintPage },
])("$name", ({ page }) => {
  it("stops at notFound for a missing client", async () => {
    clientResponse = Response.json([]);
    await expect(page(props)).rejects.toThrow("not found");
    expect(reads).toEqual(["clients"]);
  });

  it("propagates a safe client read error before fetching anything else", async () => {
    clientResponse = Response.json({ code: "42501", message: "private" }, { status: 403 });
    await expect(page(props)).rejects.toThrow(/^Failed to load client: 42501$/);
    expect(reads).toEqual(["clients"]);
  });
});

it("still loads session history and the studio roster for the full profile", async () => {
  const profile = await getClientById("studio-a", "c1");
  expect(profile?.sessions[0].id).toBe("visit");
  expect(profile?.practitioners[0].display_name).toBe("Pat");
  expect(reads.sort()).toEqual(["clients", "practitioners", "sessions"]);
});
