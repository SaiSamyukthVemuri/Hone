
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { NEW_CLIENT_WAITLIST_SLUGS_ENV } from "@/lib/booking/new-client-waitlist";
const WAITLISTED_SLUG = "e2e-waitlist-p0";
const OPEN_SLUG = "e2e-open-studio";
const TOKEN = "raw-url-token";
type ServiceShape = {
  name: string;
  modality: string | null;
  price_cents: number | null;
};
const FREE_CONSULT: ServiceShape = {
  name: "New Client Consultation",
  modality: "consultation",
  price_cents: 0,
};
const TREATMENT: ServiceShape = {
  name: "Full Face",
  modality: "electrolysis",
  price_cents: 9_000,
};
const projections: string[] = [];
const tableProjections: { table: string; projection: string }[] = [];
const scenario = {
  tokenResolves: true,
  status: "confirmed" as string,
  startsAt: new Date(Date.now() + 86_400_000).toISOString(),
  service: FREE_CONSULT as ServiceShape,
  studioSlug: WAITLISTED_SLUG as string | null,
  flags: {} as Record<string, boolean>,
};
function embeddedColumns(select: string, alias: string): string[] | null {
  const m = new RegExp(`${alias}:[a-z_]+\\(([^)]*)\\)`).exec(select);
  return m ? m[1].split(",").map((c) => c.trim()) : null;
}
function projectEmbed<T extends Record<string, unknown>>(
  select: string,
  alias: string,
  full: T,
): Partial<T> {
  const columns = embeddedColumns(select, alias);
  if (!columns) return full;
  const out: Record<string, unknown> = {};
  for (const column of columns) {
    if (column in full) out[column] = full[column];
  }
  return out as Partial<T>;
}
function makeQuery(table: string) {
  let projection = "";
  const chain = {
    select(columns?: string) {
      projection = columns ?? "";
      projections.push(projection);
      tableProjections.push({ table, projection });
      return chain;
    },
    eq() {
      return chain;
    },
    async maybeSingle() {
      if (table === "appointments") {
        if (!scenario.tokenResolves) return { data: null, error: null };
        return {
          data: {
            id: "11111111-1111-4111-8111-111111111111",
            status: scenario.status,
            starts_at: scenario.startsAt,
            studio: projectEmbed(projection, "studio", {
              id: "22222222-2222-4222-8222-222222222222",
              name: "Test Studio",
              slug: scenario.studioSlug,
              timezone: "UTC",
              cancellation_policy_text: null,
              no_show_policy_text: null,
            }),
            service: scenario.service,
          },
          error: null,
        };
      }
      if (table === "studios") {
        return {
          data: {
            id: "22222222-2222-4222-8222-222222222222",
            name: "Test Studio",
            ...scenario.flags,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    },
  };
  return chain;
}
vi.mock("@/lib/booking/new-client-admission", async (orig) => {
  const actual =
    await orig<typeof import("@/lib/booking/new-client-admission")>();
  return {
    ...actual,
    getNewClientAdmissionMode: vi.fn(async (studio: { slug: string | null }) =>
      actual.resolveAdmission({
        storedMode: null,
          storedSetAt: null,
        readFailed: false,
        studioSlug: studio.slug,
      }),
    ),
    studioIsInWaitlistMode: vi.fn(
      async (studio: { id?: string | null; slug?: string | null }) => {
        if (!studio?.id) {
          throw new Error(
            "studioIsInWaitlistMode was called without a studio id - the route's " +
              "studio projection must include `id`",
          );
        }
        const a = actual.resolveAdmission({
          storedMode: null,
          storedSetAt: null,
          readFailed: false,
          studioSlug: studio?.slug ?? null,
        });
        return a.ok && a.mode === "waitlist";
      },
    ),
  };
});
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ from: (t: string) => makeQuery(t) }),
}));
const texting = vi.hoisted(() => ({ onNewAccount: false }));
vi.mock("@/lib/sms/shared-number-hold", async (orig) => {
  const real = await orig<typeof import("@/lib/sms/shared-number-hold")>();
  const { resolveStudioSmsName } = await import("@/lib/sms/studio-display-name");
  const studioTextingName: typeof real.studioTextingName = async (admin, studio) => (studio && texting.onNewAccount ? resolveStudioSmsName(admin, studio) : null);
  return { ...real, studioTextingName };
});
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitTokenRoute: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "rate limited",
}));
vi.mock("@/lib/booking/appointment-token", () => ({
  hashAppointmentToken: () => "a".repeat(64),
}));
vi.mock("@/lib/booking/tokens", () => ({
  verifyCancellationToken: () => ({ ok: false, error: "invalid" }),
}));
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: (props: { href: string; children?: ReactNode }) =>
      react.createElement("a", { href: props.href }, props.children),
  };
});
const ManagePage = (await import("@/app/manage/[token]/page")).default;
const { renderToStaticMarkup } = await import("react-dom/server");
const { FREE_CONSULT_WAITLIST_ONLY_HEADLINE } = await import(
  "@/lib/booking/free-consult-reschedule-policy"
);
function decode(html: string): string {
  return html
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}
async function render(): Promise<string> {
  const element = await ManagePage({ params: Promise.resolve({ token: TOKEN }) });
  return decode(renderToStaticMarkup(element));
}
beforeEach(() => {
  Object.assign(scenario, {
    tokenResolves: true,
    status: "confirmed",
    startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    service: TREATMENT,
    studioSlug: OPEN_SLUG,
    flags: {},
  });
  delete process.env[NEW_CLIENT_WAITLIST_SLUGS_ENV];
});
const RESCHEDULE = `href="/reschedule/${TOKEN}"`;
const CANCEL = `href="/cancel/${TOKEN}"`;
const PORTAL = `href="/manage/${TOKEN}/portal"`;
describe("each flag withdraws only its own CTA", () => {
  it("rescheduling off", async () => {
    scenario.flags = { client_reschedule_enabled: false };
    const html = await render();
    expect(html).not.toContain(RESCHEDULE);
    expect(html).toContain(CANCEL);
    expect(html).toContain(PORTAL);
    expect(html).toContain("To change the time of this appointment, please contact Test Studio directly.");
  });
  it("cancellation off", async () => {
    scenario.flags = { client_cancellation_enabled: false };
    const html = await render();
    expect(html).toContain(RESCHEDULE);
    expect(html).not.toContain(CANCEL);
    expect(html).toContain("To cancel this appointment, please contact Test Studio directly.");
  });
  it("portal off", async () => {
    scenario.flags = { client_portal_enabled: false };
    const html = await render();
    expect(html).toContain(RESCHEDULE);
    expect(html).toContain(CANCEL);
    expect(html).not.toContain(PORTAL);
  });
});
describe("all three off (the selected initial policy)", () => {
  beforeEach(() => {
    scenario.flags = {
      client_cancellation_enabled: false,
      client_reschedule_enabled: false,
      client_portal_enabled: false,
    };
  });
  it("a PAST appointment still gets the generic collapse, never the policy", async () => {
    scenario.startsAt = new Date(Date.now() - 86_400_000).toISOString();
    const html = await render();
    expect(html).toContain("This manage link can't be used right now.");
    expect(html).not.toContain("Appointments are managed by the studio.");
  });
});
describe("the studio header", () => {
  beforeEach(() => { texting.onNewAccount = true; });
  afterEach(() => { texting.onNewAccount = false; });
  it("is absent for a studio on the older account", async () => {
    texting.onNewAccount = false;
    expect(await render()).not.toContain(HEADER);
  });
  const HEADER = 'data-testid="studio-link-header"';
  it("a manageable appointment: the studio's name heads the page, then what the page is", async () => {
    const html = await render();
    expect(html).toContain(HEADER);
    expect(html.indexOf(HEADER)).toBeLessThan(html.indexOf("Manage appointment"));
    expect(html).toContain("Your appointment with Test Studio");
  });
  it("names the studio by studios.name when no texting name is confirmed, and reads that name only from studio_sms_identities", async () => {
    const html = await render();
    expect(html).toContain("reply STOP to any text from Test Studio");
    const named = tableProjections.filter((p) => p.projection.includes("sms_display_name")).map((p) => p.table);
    expect(named.every((t) => t === "studio_sms_identities")).toBe(true);
  });
  it("the studio-managed state still names the studio", async () => {
    scenario.flags = { client_cancellation_enabled: false, client_reschedule_enabled: false, client_portal_enabled: false };
    const html = await render();
    expect(html).toContain(HEADER);
    expect(html).toContain("Your appointment with Test Studio");
  });
  it("an unknown token or a past appointment names no studio", async () => {
    scenario.tokenResolves = false;
    let html = await render();
    expect(html).not.toContain(HEADER);
    expect(html).not.toContain("Test Studio");
    scenario.tokenResolves = true;
    scenario.startsAt = new Date(Date.now() - 86_400_000).toISOString();
    html = await render();
    expect(html).not.toContain(HEADER);
    expect(html).not.toContain("Test Studio");
  });
});
