// Sam (16 Dec, HON-90 decision 2): every new studio gets an explicit country. The operator's New studio form has no
// "set up later" choice and no default, and the action refuses a studio without a supported country before any write.

import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ adminClients: 0, logged: [] as Array<Record<string, unknown>> }));

vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error("REDIRECT " + url);
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: { id: "operator-1", email: "operator@example.test" } } }) },
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    h.adminClients += 1;
    throw new Error("ADMIN_CLIENT_REACHED");
  },
}));
vi.mock("@/lib/admin", () => ({ isAdmin: () => true }));
vi.mock("@/lib/audit/admin-actions", () => ({
  logAdminAction: async (entry: Record<string, unknown>) => {
    h.logged.push(entry);
  },
}));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: vi.fn() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/email/send-welcome", () => ({}));

const { createStudioWithOwnerInvite } = await import("@/app/admin/studios/new/actions");

function form(country: string | null): FormData {
  const data = new FormData();
  const fields: Record<string, string> = {
    name: "Country Studio",
    slug: "country-studio",
    owner_display_name: "Studio Owner",
    owner_email: "owner@example.test",
    timezone: "America/Toronto",
    billing_arrangement: "pilot_agreement",
    plan: "solo",
  };
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  if (country !== null) data.set("payment_country", country);
  return data;
}

async function outcome(country: string | null): Promise<string> {
  try {
    await createStudioWithOwnerInvite(form(country));
  } catch (error) {
    return (error as Error).message;
  }
  return "returned";
}

beforeEach(() => {
  h.adminClients = 0;
  h.logged = [];
});

describe("operator New studio requires a country", () => {
  it.each([
    ["no country field", null],
    ["the empty placeholder", ""],
    ["an unsupported country", "GB"],
  ])("refuses %s before any write", async (_label, country) => {
    const result = await outcome(country);
    expect(result).toMatch(/^REDIRECT \/admin\/studios\/new\?error=/);
    expect(decodeURIComponent(result)).toContain("Choose the payment country and currency the owner confirmed.");
    expect(h.adminClients).toBe(0);
    expect(h.logged.filter((entry) => entry.outcome === "started")).toEqual([]);
  });

  it.each(["CA", "US"])("lets %s through to the studio write", async (country) => {
    expect(await outcome(country)).toBe("ADMIN_CLIENT_REACHED");
    expect(h.adminClients).toBe(1);
  });

  it("offers no 'set up later' choice and no preselected country", () => {
    const page = readFileSync(path.resolve(__dirname, "../../../app/admin/studios/new/page.tsx"), "utf8");
    const select = page.slice(page.indexOf('id="payment_country"'), page.indexOf("</select>", page.indexOf('id="payment_country"')));
    expect(select).toMatch(/\brequired\b/);
    expect(select).toMatch(/<option value="" disabled>\s*Choose a country\s*<\/option>/);
    expect(select).not.toMatch(/later/i);
    expect(select.match(/<option value="(CA|US)"/g)).toEqual(['<option value="US"', '<option value="CA"']);
  });
});
