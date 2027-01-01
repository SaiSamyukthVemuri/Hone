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

const openReview = () => CheckPractitionerPage({ searchParams: Promise.resolve({}) });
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
        gt(key: string, value: string) { filters[`${key}>`] = value; return this; },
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
  await expect(openReview()).rejects.toThrow("not found");
  expect(createClient).not.toHaveBeenCalled();
});

it("loads staff while confirmed visits are pending and uses both results in the owner's review", async () => {
  const page = Promise.withResolvers<unknown>();
  const roster = Promise.withResolvers<unknown>();
  appointments.mockReturnValueOnce(page.promise);
  staff.mockReturnValueOnce(roster.promise);
  const review = openReview();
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
  const html = renderToStaticMarkup(await openReview());
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("check-practitioner-empty");
});

it("shows only the failure alert when the second page fails", async () => {
  appointments.mockResolvedValueOnce({ data: Array(500).fill(visit), error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
  const html = renderToStaticMarkup(await openReview());
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("Preferred");
});

it("still throws a staff rejection after appointments succeed", async () => {
  const failure = new Error("staff offline");
  staff.mockRejectedValueOnce(failure);
  await expect(openReview()).rejects.toBe(failure);
});

it("keeps the appointment rejection first even if staff rejects a turn earlier", async () => {
  const failure = new Error("visits offline");
  staff.mockRejectedValueOnce(new Error("staff offline"));
  appointments.mockImplementationOnce(async () => { await setImmediate(); throw failure; });
  await expect(openReview()).rejects.toBe(failure);
});

const LEAVING = "00000000-0000-4000-8000-0000000000a2";
const forPerson = (practitioner: string | string[]) => CheckPractitionerPage({ searchParams: Promise.resolve({ practitioner }) });
const leavingTeam = [team[0], { id: LEAVING, display_name: "Ann", role: "practitioner", active: true }];

it("lists one person's upcoming visits, reading only that person in this studio, and never offers them as the replacement", async () => {
  staff.mockResolvedValue({ data: leavingTeam, error: null });
  appointments.mockResolvedValue({
    data: [
      { ...visit, practitioner_id: LEAVING },
      { ...visit, id: "charted", practitioner_id: LEAVING, sessions: [{ performed_by_practitioner_id: LEAVING, started_at: null, deleted_at: null }] },
    ],
    error: null,
  });
  const html = renderToStaticMarkup(await forPerson(LEAVING));
  expect(appointments).toHaveBeenCalledExactlyOnceWith({
    studio_id: "studio", status: "confirmed", practitioner_id: LEAVING, "starts_at>": expect.any(String),
  });
  expect(html).toContain("Upcoming appointments for Ann");
  expect(html).toContain('href="/calendar/visit"');
  expect(html).toContain('href="/calendar/charted"');
  expect(html.match(/data-testid="check-practitioner-select"/g)).toHaveLength(1);
  expect(html).toContain('value="owner"');
  expect(html).not.toContain(`value="${LEAVING}"`);
  expect(html).toContain("Open the appointment to cancel it");
});

it("says so when that person has no upcoming visits, and links back to the team", async () => {
  staff.mockResolvedValue({ data: leavingTeam, error: null });
  appointments.mockResolvedValue({ data: [], error: null });
  const html = renderToStaticMarkup(await forPerson(LEAVING));
  expect(html).toContain("Ann has no upcoming appointments.");
  expect(html).toContain('href="/settings/team#practitioners"');
});

it("shows a failure, not an empty list, when that person's visits cannot be read", async () => {
  staff.mockResolvedValue({ data: leavingTeam, error: null });
  appointments.mockResolvedValue({ data: null, error: { code: "XX000" } });
  const html = renderToStaticMarkup(await forPerson(LEAVING));
  expect(html).toContain('role="alert"');
  expect(html).not.toContain("no upcoming appointments");
});

it.each([["a malformed id", "nope"], ["a repeated id", [LEAVING, LEAVING]], ["someone outside this studio", "00000000-0000-4000-8000-0000000000ff"]])(
  "answers not found for %s", async (_name, id) => {
    staff.mockResolvedValue({ data: leavingTeam, error: null });
    await expect(forPerson(id)).rejects.toThrow("not found");
  },
);
