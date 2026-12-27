import { createClient } from "@supabase/supabase-js";
import { afterEach, expect, it, vi } from "vitest";
import { shouldShowReviewLink } from "@/lib/appointments/review-link";

function studio(failure?: string) {
  const calls: { step: string; at: number }[] = [];
  const db = createClient("https://fixture.test", "fixture", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: async (raw, init) => {
      const url = new URL(String(raw));
      if (url.searchParams.get("studio_id") !== "eq.studio-a") throw new Error("missing studio");
      const step = url.pathname.endsWith("/practitioners") ? "roster"
        : url.pathname.endsWith("/sessions") ? "sessions"
        : init?.method === "HEAD" ? "unassigned" : "other";
      calls.push({ step, at: Date.now() });
      await new Promise(resolve => setTimeout(resolve, 35));
      if (step === failure) return Response.json({ code: "42501" }, { status: 403 });
      if (step === "roster") return Response.json([{ id: "a", active: true, role: "owner" }]);
      if (step === "unassigned") return new Response(null, { headers: { "Content-Range": "*/0" } });
      return Response.json([]);
    } },
  });
  return { db, calls };
}

afterEach(() => { vi.useRealTimers(); });

it("checks a clean solo calendar in two round trips after the owner gate", async () => {
  vi.useFakeTimers({ now: 0 });
  const { db, calls } = studio();
  const shown = shouldShowReviewLink("studio-a", db);
  await vi.runAllTimersAsync();
  expect(await shown).toBe(false);
  expect(calls[0]).toEqual({ step: "roster", at: 0 });
  expect(calls.slice(1).map(c => c.step).sort()).toEqual(["other", "sessions", "unassigned"]);
  expect(calls.slice(1).map(c => c.at)).toEqual([35, 35, 35]);
});

it.each(["sessions", "other", "unassigned"])("keeps review visible on a failed %s read", async failure => {
  vi.useFakeTimers();
  const { db } = studio(failure);
  const shown = shouldShowReviewLink("studio-a", db);
  await vi.runAllTimersAsync();
  expect(await shown).toBe(true);
});
