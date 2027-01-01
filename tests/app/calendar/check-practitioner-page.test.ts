import { setImmediate } from "node:timers/promises";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import CheckPractitionerPage from "@/app/(app)/calendar/check-practitioner/page";

const { auth, createClient } = vi.hoisted(() => ({ auth: vi.fn(), createClient: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ requirePractitionerWithStudio: auth }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("not found"); },
  useRouter: () => ({}),
}));

const staff = vi.fn();
const appointments = vi.fn();
const visit = {
  id: "visit", starts_at: "2099-01-01T10:00:00Z", practitioner_id: "owner",
  client: { name: "Stored", preferred_name: "Preferred" },
};
const team = [
  { id: "owner", display_name: "Olive", role: "owner", active: true },
  { id: "other", display_name: "Ann", role: "practitioner", active: true },
];

beforeEach(() => {
  vi.resetAllMocks();
  auth.mockResolvedValue({ practitioner: { role: "owner" }, studio: { id: "studio" } });
  staff.mockResolvedValue({ data: team, error: null });
  appointments.mockResolvedValue({ data: [visit], error: null });
  createClient.mockResolvedValue({
    from(table: string) {
      const filters: Record<string, string> = {};
      return {
        select() { return this; },
        eq(key: string, value: string) { filters[key] = value; return this; },
        order() { return this; },
        range() { return this; },
        then(resolve: (value: unknown) => void, reject: (error: unknown) => void) {
          const read = table === "practitioners" ? staff : appointments;
          return read(filters).then(resolve, reject);
        },
      };
    },
  });
});

it("refuses a non-owner before creating the review client", async () => {
  auth.mockResolvedValue({ practitioner: { role: "practitioner" }, studio: { id: "studio" } });
  await expect(CheckPractitionerPage()).rejects.toThrow("not found");
  expect(createClient).not.toHaveBeenCalled();
});

it("loads staff while confirmed visits are pending and uses both results in the owner's review", async () => {
  const page = Promise.withResolvers<unknown>();
  const roster = Promise.withResolvers<unknown>();
  appointments.mockReturnValueOnce(page.promise);
  staff.mockReturnValueOnce(roster.promise);
  const review = CheckPractitionerPage();
  await setImmediate();
  expect(staff).toHaveBeenCalledExactlyOnceWith({ studio_id: "studio" });
  expect(appointments).toHaveBeenCalledExactlyOnceWith({ studio_id: "studio", status: "confirmed" });
  page.resolve({ data: [visit], error: null });
  roster.resolve({ data: team, error: null });
  const html = renderToStaticMarkup(await review);
  expect(html).toContain("Preferred");
  expect(html).toContain('href="/calendar/visit"');
  expect(html).toContain('value="other"');
});

it("shows a failure instead of an empty review when staff cannot be loaded", async () => {
  staff.mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
  const html = renderToStaticMarkup(await CheckPractitionerPage());
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("check-practitioner-empty");
});

it("shows only the failure alert when the second page fails", async () => {
  appointments.mockResolvedValueOnce({ data: Array(500).fill(visit), error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
  const html = renderToStaticMarkup(await CheckPractitionerPage());
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("Preferred");
});

it("still throws a staff rejection after appointments succeed", async () => {
  const failure = new Error("staff offline");
  staff.mockRejectedValueOnce(failure);
  await expect(CheckPractitionerPage()).rejects.toBe(failure);
});

it("keeps the appointment rejection first even if staff rejects a turn earlier", async () => {
  const failure = new Error("visits offline");
  staff.mockRejectedValueOnce(new Error("staff offline"));
  appointments.mockImplementationOnce(async () => { await setImmediate(); throw failure; });
  await expect(CheckPractitionerPage()).rejects.toBe(failure);
});
