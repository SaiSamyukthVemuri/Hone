import { renderToReadableStream } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { record } from "@/tests/lib/admin/fixtures";
import StudiosPage from "@/app/admin/studios/page";
import { loadStudioListSignIns } from "@/lib/admin/studio-list-sign-in";
import { loadStudios } from "@/lib/admin/studios";
vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/admin/studio-list-sign-in", () => ({ loadStudioListSignIns: vi.fn() }));
vi.mock("@/lib/admin/studios", () => ({ loadStudios: vi.fn() }));
vi.mock("@/lib/admin/business/book-reads", () => ({ loadSample: async () => null }));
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
  expect(text).not.toContain("No work yet");
});

it("a search that finds nothing offers every studio again", async () => {
  const text = await html({ q: "nobody" });
  expect(text).toContain("No studio matches");
  expect(text).toContain("0 of 1 studio");
  expect(text).toContain('value="nobody"');
});
