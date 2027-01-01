import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => ({ rpc })) }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: vi.fn(async () => ({ practitioner: { id: "p1" }, studio: { id: "st1" } })) }));

const { completeSessionChartAction, reopenSessionChartAction } = await import(
  "@/app/(app)/clients/[id]/sessions/[sessionId]/chart-completion-actions"
);
const { ChartCompletionControl } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/ChartCompletionControl");

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: null, error: null });
});

describe("finish and reopen a chart", () => {
  it("finishing calls the complete command for that session only", async () => {
    expect(await completeSessionChartAction(form({ session_id: "s1", client_id: "c1" }))).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith("complete_session_chart", { p_session_id: "s1" });
  });
  it("an empty chart is refused in plain words", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "23514", message: "raw" } });
    const r = await completeSessionChartAction(form({ session_id: "s1", client_id: "c1" }));
    expect(r).toEqual({ ok: false, error: "Save at least one treatment area before finishing the chart." });
  });
  it("reopening needs a reason of at least 3 characters, trimmed, before anything is sent", async () => {
    expect(await reopenSessionChartAction(form({ session_id: "s1", client_id: "c1", reason: "  x " }))).toEqual({
      ok: false,
      error: "Say why the chart is being reopened.",
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(await reopenSessionChartAction(form({ session_id: "s1", client_id: "c1", reason: "  Add area  " }))).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith("reopen_session_chart", { p_session_id: "s1", p_reason: "Add area" });
  });
});

describe("the chart state on the session", () => {
  const html = (props: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(ChartCompletionControl as never, { sessionId: "s1", clientId: "c1", timezone: "America/Toronto", ...props } as never))
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");
  it("an open chart says so and offers Finish chart", () => {
    const t = html({ completedAt: null, editedAfterCompletion: false });
    expect(t).toContain("Chart open");
    expect(t).toContain("Finish chart");
    expect(t).not.toContain("Reopen");
  });
  it("a complete chart shows when, offers Reopen, and flags an edit after completion", () => {
    const t = html({ completedAt: "2026-12-18T15:00:00.000Z", editedAfterCompletion: true });
    expect(t).toContain("Chart complete");
    expect(t).toContain("Dec 18, 2026");
    expect(t).toContain("Edited after completion");
    expect(t).toContain("Reopen");
    expect(t).not.toContain("Finish chart");
  });
  it("shows nothing for a session from before chart completion was tracked", () => {
    expect(html({ completedAt: null, editedAfterCompletion: false, tracked: false }).trim()).toBe("");
  });
});
