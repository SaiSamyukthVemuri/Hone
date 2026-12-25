import { renderToReadableStream } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { record } from "@/tests/lib/admin/fixtures";
import StudiosPage from "@/app/admin/studios/page";
import { loadBook } from "@/lib/admin/business/book-reads";
import type { Book } from "@/lib/admin/business/definitions";
import { loadStudioListSignIns } from "@/lib/admin/studio-list-sign-in";
import { loadStudios } from "@/lib/admin/studios";
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/admin/studio-list-sign-in", () => ({ loadStudioListSignIns: vi.fn() }));
vi.mock("@/lib/admin/studios", () => ({ loadStudios: vi.fn() }));
vi.mock("@/lib/admin/business/book-reads", () => ({ loadSample: async () => null, loadBook: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));

const page = async (params: Record<string, string> = {}) => renderToReadableStream(await StudiosPage({ searchParams: Promise.resolve(params) }));
const html = async (params?: Record<string, string>) => new Response(await page(params)).text();
beforeEach(() => {
  vi.mocked(loadStudioListSignIns).mockReset().mockResolvedValue(new Map());
  vi.mocked(loadStudios).mockReset().mockResolvedValue({ studios: [record({ id: "studio-1" })], unread: [] });
});

it("streams the studio list before the last sign-in resolves", async () => {
  const at = "2026-11-26T15:00:00Z";
  let finish!: () => void;
  vi.mocked(loadStudioListSignIns).mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve(new Map([["studio-1", { state: "signed_in", at }]]));
  }));
  const reader = (await page()).pipeThrough(new TextDecoderStream()).getReader();
  let shell = "";
  while (!shell.includes("Loading…")) {
    const chunk = await reader.read();
    if (chunk.done) break;
    shell += chunk.value;
  }
  finish();
  expect(shell).toContain("Example studio");
  expect(shell).toContain("Loading…");
  expect(shell).not.toContain("Signed in");
  let tail = "";
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) tail += chunk.value;
  expect(tail).toContain("Signed in");
  expect(vi.mocked(loadStudioListSignIns)).toHaveBeenCalledExactlyOnceWith({}, ["studio-1"]);
});

it("shows Unknown, and still renders the page, when the sign-in loader throws", async () => {
  vi.mocked(loadStudioListSignIns).mockRejectedValueOnce(new Error("boom"));
  const text = await html();
  expect(text).toContain("Example studio");
  expect(text).toContain("Last sign-in unknown");
  expect(text).not.toContain("boom");
});

it("names what could not be read, and shows it as unknown", async () => {
  vi.mocked(loadStudios).mockResolvedValue({ studios: [record({ lifecycle: { key: "unknown", stopsAt: null }, lastActivityAt: "unknown", subscription: "unknown" })], unread: ["subscriptions"] });
  const text = await html();
  expect(text).toContain("Could not read: subscriptions");
  expect(text).toContain("Last activity unknown");
  expect(text).not.toContain("No activity yet");
});

it("a search that finds nothing offers every studio again", async () => {
  const text = await html({ q: "nobody" });
  expect(text).toContain("No studio matches");
  expect(text).toContain("0 of 1 studio");
  expect(text).toContain('value="nobody"');
});

it("says No activity yet, and reads no money, while the list is not sorted by money", async () => {
  vi.mocked(loadStudios).mockResolvedValue({ studios: [record({ lastActivityAt: null })], unread: [] });
  expect(await html({ sort: "activity-asc" })).toContain("No activity yet");
  expect(vi.mocked(loadBook)).not.toHaveBeenCalled();
});

it("sorted by money, it names the currency, and tells nothing on record from unknown", async () => {
  const book = (state: "ok" | "never"): Book => ({ now: "2026-12-25T00:00:00Z", mode: "test", changes: [], people: [], costs: [], unread: [], compared: { state, at: null, coversFrom: null },
    studios: [{ id: "a", name: "Birch", access: "subscription", grandfathered: false, trialUntil: null, country: null, region: null, createdAt: "2026-09-01T00:00:00Z", renewsAt: null, subscription: null, lastActivityAt: null }],
    entries: [{ id: "e", kind: "payment", source: "platform_fee", studioId: "a", at: "2026-10-10T15:00:00Z", currency: "CAD", totalCents: 1250, taxCents: 0, taxes: [], taxOff: false, record: "r", settled: true }] });
  vi.mocked(loadStudios).mockResolvedValue({ studios: [record({ id: "a", name: "Birch" }), record({ id: "b", name: "Alder" })], unread: [] });
  vi.mocked(loadBook).mockResolvedValue({ book: book("ok"), sample: null, sampleGap: null });
  const text = await html({ sort: "fees-desc", currency: "CAD" });
  expect(text).toContain("Platform fee revenue, CAD");
  expect(text).toContain("$12.50");
  expect(text).toContain("None in CAD");
  expect(text.indexOf("Birch")).toBeLessThan(text.indexOf("Alder"));
  vi.mocked(loadBook).mockResolvedValue({ book: book("never"), sample: null, sampleGap: null });
  const unsure = await html({ sort: "fees-desc", currency: "CAD" });
  expect(unsure).toContain("Unknown");
  expect(unsure).not.toContain("None in CAD");
});
