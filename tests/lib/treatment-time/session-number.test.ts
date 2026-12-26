import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";
import { getSessionNumberForClient, getTotalTreatmentTime, getTreatmentTimeByArea } from "@/lib/treatment-time/queries";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

function history(rows: unknown[]) {
  const requests: URL[] = [];
  vi.mocked(createClient).mockResolvedValue(createSupabaseClient("https://test.invalid", "fixture", {
    global: {
      fetch: async (input) => {
        requests.push(new URL(String(input)));
        return Response.json(rows);
      },
    },
  }));
  return requests;
}

const entries = "electrolysis_entries(deleted_at),laser_entries(deleted_at)";
const target = { id: "a", started_at: "2026-12-02T10:00:00Z", blocks: [], electrolysis_entries: [], laser_entries: [] };
const prior = {
  ...target, id: "prior", started_at: "2026-12-01T10:00:00Z",
  blocks: [
    { minutes_performed: 8, deleted_at: null },
    { minutes_performed: 30, deleted_at: target.started_at },
    { minutes_performed: null, deleted_at: null },
    { minutes_performed: 7, deleted_at: null },
  ],
};

it("requests only numbering fields in one scoped newest-first read", async () => {
  const requests = history([target, prior]);
  expect(await getSessionNumberForClient("studio", "client", "a")).toEqual({ sessionNumber: 2, totalMinutesBefore: 15 });
  expect(requests).toHaveLength(1);
  expect(requests[0].pathname).toBe("/rest/v1/sessions");
  expect(Object.fromEntries(requests[0].searchParams)).toEqual({
    select: `id,started_at,blocks:session_blocks(minutes_performed,deleted_at),${entries}`,
    studio_id: "eq.studio", client_id: "eq.client", modality: "eq.electrolysis",
    deleted_at: "is.null", order: "started_at.desc",
  });
});

it.each(["electrolysis_entries", "laser_entries"])("respects returned order when a tied chart has only %s", async (key) => {
  const empty = { ...target, id: "z" };
  const live = { ...empty, [key]: [{ deleted_at: null }] };
  const deleted = { ...empty, [key]: [{ deleted_at: target.started_at }] };
  const number = () => getSessionNumberForClient("studio", "client", "a");

  history([target, live, prior]);
  expect(await number()).toEqual({ sessionNumber: 3, totalMinutesBefore: 15 });
  history([target, deleted, prior]);
  expect(await number()).toEqual({ sessionNumber: 2, totalMinutesBefore: 15 });
  history([target, empty, prior]);
  expect(await number()).toEqual({ sessionNumber: 2, totalMinutesBefore: 15 });
  history([live, target, prior]);
  expect(await number()).toEqual({ sessionNumber: 2, totalMinutesBefore: 15 });
});

it("keeps the same full request for profile totals and the area breakdown", async () => {
  const requests = history([{ ...prior, blocks: [{ ...prior.blocks[0], structured_areas: [{ area: "Chin" }] }] }]);
  expect(await getTotalTreatmentTime("studio", "client")).toEqual({ sessionCount: 1, totalMinutes: 8, lastSessionAt: prior.started_at });
  expect(await getTreatmentTimeByArea("studio", "client")).toEqual([{ area: "Chin", minutes: 8, percentage: 100 }]);
  expect(requests).toHaveLength(2);
  expect(requests[0].href).toBe(requests[1].href);
  expect(requests[0].searchParams.get("select")).toBe(
    `id,started_at,studio_id,blocks:session_blocks(block_name,primary_area,minutes_performed,deleted_at,structured_areas:session_block_areas(id,area,display_order,created_at)),${entries}`,
  );
});
