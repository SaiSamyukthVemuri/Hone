import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// Rendered-text tests for the owner screens: each assertion is on the TEXT a person sees in a named screen state, from the real
// component. No assertion here compares a constant with itself or reads source text. Stores and senders are mocked; no database.

const h = vi.hoisted(() => ({ practitioner: vi.fn(), attention: vi.fn(), declined: vi.fn(), capacity: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", async (orig) => ({ ...(await orig<Record<string, unknown>>()), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/queries", async (orig) => ({ ...(await orig<Record<string, unknown>>()), requirePractitionerWithStudio: h.practitioner }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<Record<string, unknown>>()), redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/lib/waitlist/needs-attention", async (orig) => ({ ...(await orig<Record<string, unknown>>()), loadNeedsAttention: h.attention }));
vi.mock("@/lib/waitlist/declined-attention", () => ({ loadDeclinedAttention: h.declined }));
vi.mock("@/app/(app)/settings/waitlist/window-capacity-actions", () => ({ estimateWindowCapacityAction: h.capacity }));
vi.mock("@/app/(app)/settings/waitlist/follow-up-actions", () => ({
  markHandledAction: vi.fn(),
  keepWithdrawalAction: vi.fn(),
  eraseAnswersAction: vi.fn(),
  linkAppointmentAction: vi.fn(),
}));

// A client whose every query resolves to an empty, error-free result, however it is chained.
// The studio has one bookable consultation service (the page needs one before it asks for an allowance); every other table is empty.
const SERVICE_ROWS = [{ id: "22222222-2222-4222-8222-222222222222", name: "Consultation", modality: "consultation", active: true }];
function queryFor(data: unknown[]): unknown {
  const result = { data, error: null, count: data.length };
  const node: unknown = new Proxy(function () {}, {
    get: (_t, prop) => (prop === "then" ? (res: (v: unknown) => unknown) => Promise.resolve(result).then(res) : node),
    apply: () => node,
  });
  return node;
}
const emptyClient = () => {
  const empty = queryFor([]);
  return { from: (table: string) => (table === "services" ? queryFor(SERVICE_ROWS) : empty), rpc: () => empty, auth: { admin: {} } };
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => emptyClient() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => emptyClient() }));

import WaitlistSettingsPage from "@/app/(app)/settings/waitlist/page";
import { buildWaitlistDeclineOwnerEmail } from "@/lib/email/templates/waitlist-decline-owner";

/** What a person reads: tags gone, entities decoded to the characters on screen, whitespace collapsed. */
const readable = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&rsquo;|&#8217;/g, "’")
    .replace(/&hellip;|&#8230;/g, "…")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const STUDIO = { id: "11111111-1111-4111-8111-111111111111", timezone: "UTC", slug: "synthetic" };

async function ownerPage(): Promise<string> {
  h.practitioner.mockResolvedValue({ practitioner: { id: "p1", role: "owner", user_id: "u1" }, studio: STUDIO });
  return readable(renderToStaticMarkup(await WaitlistSettingsPage({ searchParams: Promise.resolve({}) })));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.attention.mockResolvedValue({ kind: "ok", total: 0, shown: [] });
  h.declined.mockResolvedValue({ kind: "ok", total: 0, shown: [], ids: new Set() });
  h.capacity.mockResolvedValue({ ok: false });
});

describe("the owner's Waitlist page: the allowance", () => {
  it("says it could not check, and to reload, when the estimate is unavailable", async () => {
    h.capacity.mockResolvedValue({ ok: false });
    const page = await ownerPage();
    expect(page).not.toContain("consultation appointments available");
    expect(page).toContain(
      "We couldn’t check availability just now. Reload the page to see how many people you can invite. Availability can change; invitations don’t reserve appointments.",
    );
  });
});

describe("the owner email, as rendered", () => {
  const mail = buildWaitlistDeclineOwnerEmail({ appOrigin: "https://app.example.test/" });
  it("says the one approved sentence in the text and html bodies, with the button and the sign-in link, and names no one", () => {
    expect(mail.subject).toBe("A waitlist response needs your attention");
    for (const body of [mail.text, readable(mail.html)]) {
      expect(body).toContain("Someone responded to your consultation invitation. Sign in to review their response and follow up.");
      expect(body).toContain("Review response");
    }
    // The link is an attribute in the html and a line in the text.
    expect(mail.text).toContain("https://app.example.test/waitlist?followup=1#follow-up");
    expect(mail.html).toContain('href="https://app.example.test/waitlist?followup=1#follow-up"');
    expect(readable(mail.html)).not.toMatch(/Synthetic|@|\d{3}[-. ]?\d{4}/);
    // No answer text and no test-fixture wording in either body, raw or rendered (the template takes no answer input at all).
    for (const body of [mail.text, mail.html, readable(mail.html)]) expect(body).not.toMatch(/Synthetic|mornings/);
  });
});
