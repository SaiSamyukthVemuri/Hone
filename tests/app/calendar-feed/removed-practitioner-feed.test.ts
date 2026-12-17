import { beforeEach, describe, expect, it, vi } from "vitest";
const TOKEN = "removedmemberfeedtoken_0123456789abcdef";
const state = vi.hoisted(() => ({ practitionerActive: true, appointmentReads: 0 }));
function builder(result: () => { data: unknown; error: unknown }, onRead?: () => void) {
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "gte", "order"]) b[m] = () => b;
  b.maybeSingle = () => Promise.resolve(result());
  b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => {
    onRead?.();
    return Promise.resolve(result()).then(onF, onR);
  };
  return b;
}
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: vi.fn(() => ({
    from: (table: string) => {
      if (table === "practitioners") {
        return builder(() => ({ data: { id: "p1", studio_id: "s1", active: state.practitionerActive }, error: null }));
      }
      if (table === "studios") {
        return builder(() => ({ data: { id: "s1", address: null, suspended_at: null }, error: null }));
      }
      if (table === "appointments") {
        return builder(
          () => ({ data: [{ id: "a1", starts_at: "2026-12-08T15:00:00.000Z", ends_at: "2026-12-08T15:30:00.000Z" }], error: null }),
          () => {
            state.appointmentReads += 1;
          },
        );
      }
      return builder(() => ({ data: null, error: null }));
    },
  })),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: vi.fn(() => "https://hone.care") }));
import { GET } from "@/app/calendar-feed/[token]/route";
function fetchFeed() {
  return GET(new Request(`https://hone.care/calendar-feed/${TOKEN}.ics`), { params: Promise.resolve({ token: `${TOKEN}.ics` }) });
}
beforeEach(() => {
  state.appointmentReads = 0;
});
describe("a removed practitioner's calendar feed URL", () => {
  it("CONTROL: while the practitioner is active the same URL serves their calendar", async () => {
    state.practitionerActive = true;
    const res = await fetchFeed();
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("BEGIN:VCALENDAR");
  });
  it("stops serving once the practitioner is removed, and reads no appointments", async () => {
    state.practitionerActive = false;
    const res = await fetchFeed();
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("VCALENDAR");
    expect(state.appointmentReads).toBe(0);
  });
});
