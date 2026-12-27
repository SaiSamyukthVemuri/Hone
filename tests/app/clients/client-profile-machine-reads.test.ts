import { createClient } from "@supabase/supabase-js";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { MachineSetupBlock } from "@/lib/machines/profile-machine-setups";
import ClientPage from "@/app/(app)/clients/[id]/page";

const connect = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => connect() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: connect }));
vi.mock("@/lib/supabase/queries", async (original) => ({
  ...await original<typeof import("@/lib/supabase/queries")>(),
  requirePractitionerWithStudio: async () => ({
    studio: { id: "studio", timezone: "UTC" }, practitioner: { id: "staff", role: "owner" },
  }),
  getClientById: async () => ({
    client: { id: "client", name: "Synthetic Client" }, pricing: [], practitioners: [], attributionRoster: [], sessions,
  }),
}));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  useRouter: () => ({}), usePathname: () => "/clients/client", useSearchParams: () => new URLSearchParams(),
}));

const sessions = Array.from({ length: 16 }, (_, i) => ({
  id: `s${i + 1}`, started_at: new Date(Date.UTC(2026, 0, 16 - i)).toISOString(),
  record_status: "finalized", modality: "electrolysis", electrolysis_entries: [], laser_entries: [],
}));
const profile = "dectro-apilus:senior-3g";
const blocks = sessions.map((session, i) => ({
  id: `b${i + 1}`, session_id: session.id, primary_area: i === 15 ? "Jawline" : "Chin",
  machine_profile_id: profile, machine_mode_key: "flash", minutes_performed: 10, sort_order: 0,
}));
const requestFor = (n: number) => ({ p_block_id: `b${n}`, p_session_id: `s${n}` });

type Block = MachineSetupBlock & { primary_area: string };

async function renderProfile(tab: string, page = "1", options: {
  beforeRead?: (url: URL) => Promise<void>;
  summary?: Block[];
  intel?: Block[];
  result?: "missing" | "failed";
} = {}) {
  const calls: ReturnType<typeof requestFor>[] = [];
  connect.mockReturnValue(createClient("https://profile.example.test", "synthetic-key", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      await options.beforeRead?.(url);
      if (url.pathname.endsWith("/session_blocks")) {
        const summary = url.searchParams.get("select")?.includes("sort_order");
        return Response.json((summary ? options.summary : options.intel) ?? blocks);
      }
      if (!url.pathname.endsWith("/rpc/setup_readings_for_block")) return Response.json([]);
      const args: ReturnType<typeof requestFor> = JSON.parse(String(init?.body));
      calls.push(args);
      if (options.result === "failed") return Response.json({ code: "42501", message: "denied" }, { status: 403 });
      if (options.result === "missing") return Response.json([]);
      return Response.json([{
        session_block_id: args.p_block_id, machine_profile_id: profile, machine_profile_version: 2,
        mode_key: "flash", group_key: "g1", channels: [], stage_key: null, field_key: "hf_intensity",
        value_numeric: Number(args.p_block_id.slice(1)), native_unit: "%", decimals: 0,
        revision: 1, capture_id: "c1", recorded_at: "2026-01-16T10:00:00Z",
      }]);
    } },
  }));
  const html = renderToStaticMarkup(await ClientPage({
    params: Promise.resolve({ id: "client" }),
    searchParams: Promise.resolve({ tab, sessions_page: page }),
  }));
  expect(html).toContain("Chin · Electrolysis");
  expect(html).toMatch(/Charted sessions<\/h2><p[^>]*>16<\/p>/);
  return { calls, html };
}

it("reads the last treatment and latest setting per area on Overview", async () => {
  const { calls, html } = await renderProfile("overview");
  expect(html).toContain("H.F. intensity 1 %");
  expect(html).toContain("H.F. intensity 16 %");
  expect(calls).toHaveLength(2);
  expect(calls).toEqual(expect.arrayContaining([requestFor(1), requestFor(16)]));
});

it("skips the older area's latest setting until its timeline row is visible", async () => {
  const { calls, html } = await renderProfile("sessions");
  expect(html).toContain("H.F. intensity 1 %");
  expect(html).not.toContain("H.F. intensity 16 %");
  expect(calls).toHaveLength(15);
  expect(calls).toEqual(expect.arrayContaining(Array.from({ length: 15 }, (_, i) => requestFor(i + 1))));
});

it("skips the off-page last treatment on the second timeline page", async () => {
  const { calls, html } = await renderProfile("sessions", "2");
  expect(html).toContain("H.F. intensity 16 %");
  expect(html).not.toContain("H.F. intensity 1 %");
  expect(calls).toEqual([requestFor(16)]);
});

it("keeps a visible block found native only in intelligence and skips its intelligence-only sibling", async () => {
  const { calls, html } = await renderProfile("sessions", "2", {
    summary: [...blocks.slice(0, 15), { ...blocks[15], machine_profile_id: null }],
    intel: [...blocks, { ...blocks[15], id: "b17", primary_area: "Neck" }],
  });
  expect(html).toContain("H.F. intensity 16 %");
  expect(calls).toEqual([requestFor(16)]);
});

it("skips a page with only a legacy summary even if intelligence has another block for that session", async () => {
  const legacy = { id: "legacy", session_id: "s16", primary_area: "Neck", mode: "thermo", energy_level: 11 };
  const { calls, html } = await renderProfile("sessions", "2", { summary: [...blocks.slice(0, 15), legacy] });
  expect(html).toContain("Thermolysis - EL 11");
  expect(calls).toEqual([]);
});

it.each(["failed", "missing"] as const)("preserves the %s setting fallback", async (result) => {
  const { calls, html } = await renderProfile("sessions", "2", { result });
  if (result === "failed") {
    expect(html).toContain("Machine settings couldn&#x27;t be read");
  } else {
    expect(html).toContain(">10 min</span>");
    expect(html).not.toContain("Machine settings couldn&#x27;t be read");
  }
  expect(calls).toEqual([requestFor(16)]);
});

it.each(["health", "photos", "notes", "messages", "billing"])("does not fetch machine settings on %s", async (tab) => {
  expect((await renderProfile(tab)).calls).toEqual([]);
});

it("attaches treatment areas while the independent photo list is still loading", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const reads: string[] = [];
  const profile = renderProfile("photos", "1", {
    beforeRead: async ({ pathname }) => {
      reads.push(pathname);
      if (pathname.endsWith("/treatment_images")) await pending;
    },
  });
  try {
    await vi.waitFor(() => {
      expect(reads).toContain("/rest/v1/treatment_images");
      expect(reads).toContain("/rest/v1/session_block_areas");
    });
  } finally {
    release();
    await profile;
  }
});

it("starts visible session attachments before structured areas finish loading", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const reads: URL[] = [];
  const profile = renderProfile("sessions", "2", {
    beforeRead: async (url) => {
      reads.push(url);
      if (url.pathname.endsWith("/session_block_areas")) await pending;
    },
  });
  try {
    await vi.waitFor(() => {
      expect(reads.some((url) => url.pathname.endsWith("/session_block_areas"))).toBe(true);
      for (const table of ["treatment_images", "payment_charge_attempts"]) {
        const [query] = reads.filter((url) => url.pathname.endsWith("/" + table));
        expect(query?.searchParams.get("session_id")).toBe("in.(s16)");
        expect(query?.searchParams.get("studio_id")).toBe("eq.studio");
        expect(query?.searchParams.get("client_id")).toBe("eq.client");
      }
    });
  } finally {
    release();
    await profile;
  }
});
