import { beforeEach, expect, it, vi } from "vitest";
import { createServiceAction, toggleServiceActiveAction, updateServiceAction } from "@/app/(app)/settings/services/actions";
const db = vi.hoisted(() => ({
  insert: vi.fn(),
  update: vi.fn(),
  select: vi.fn(),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { role: "owner" }, studio: { id: "test-studio" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => db }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
function olderForm() {
  const data = new FormData();
  data.set("name", "Consultation");
  data.set("default_duration_minutes", "30");
  data.set("sort_order", "10");
  return data;
}
beforeEach(() => vi.clearAllMocks());
it("saving an older service form cannot undo a newer reorder", async () => {
  db.update.mockReturnValue({ eq: () => ({ eq: async () => ({ error: null }) }) });
  const data = olderForm();
  data.set("id", "existing-service");
  data.set("active", "true");
  data.set("visibility", "public");
  await updateServiceAction(data);
  expect(db.update).toHaveBeenCalledOnce();
  expect(db.update.mock.calls[0][0]).toMatchObject({ name: "Consultation" });
  for (const field of ["sort_order", "staff_booking", "active"]) {
    expect(db.update.mock.calls[0][0]).not.toHaveProperty(field);
  }
});
it("appends a new service after the last position even if a form submits an earlier one", async () => {
  const last = { data: { sort_order: 80 }, error: null };
  const query = {
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: async () => last,
  };
  db.select.mockReturnValue(query);
  db.insert.mockResolvedValue({ error: null });
  const data = olderForm();
  data.set("new_service_name", "Consultation");
  data.delete("name");
  data.set("visibility", "public");
  await createServiceAction(data);
  expect(query.eq).toHaveBeenCalledWith("studio_id", "test-studio");
  expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ sort_order: 90, active: true, staff_booking: null }));
});

function newService(...visibility: string[]) {
  const data = new FormData();
  data.set("new_service_name", "Extended session");
  data.set("default_duration_minutes", "90");
  data.set("price_dollars", "175");
  for (const choice of visibility) data.append("visibility", choice);
  return data;
}

it("never assumes public when visibility is missing, unknown or ambiguous", async () => {
  for (const data of [olderForm(), newService(), newService("private"), newService("public", "staff_only")]) {
    expect(await createServiceAction(data)).toMatchObject({ ok: false });
  }
  expect(db.insert).not.toHaveBeenCalled();
});

it("creates a priced staff-only service in one write and never publishes on a missing-column retry", async () => {
  db.select.mockReturnValue({
    eq: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(),
    limit: vi.fn().mockReturnThis(),
    maybeSingle: async () => ({ data: null, error: null }),
  });
  db.insert.mockResolvedValue({ error: null });
  const data = newService("staff_only");
  data.set("active", "true");
  expect(await createServiceAction(data)).toEqual({ ok: true });
  expect(db.insert).toHaveBeenCalledOnce();
  db.insert.mockResolvedValueOnce({ error: { code: "42703", message: "column services.calendar_color does not exist" } });
  expect(await createServiceAction(data)).toEqual({ ok: true });
  expect(db.insert).toHaveBeenCalledTimes(3);
  db.insert.mockResolvedValueOnce({ error: { code: "42703", message: "column services.staff_booking does not exist" } });
  expect(await createServiceAction(data)).toMatchObject({ ok: false });
  expect(db.insert).toHaveBeenCalledTimes(4);
  for (const [row] of db.insert.mock.calls) {
    expect(row).toMatchObject({
      studio_id: "test-studio", name: "Extended session", active: false,
      staff_booking: "enabled", price_cents: 17500, default_duration_minutes: 90,
    });
  }
});

it.each([
  ["archive", "enabled", "archived"],
  ["restore", "archived", "enabled"],
])("only allows %s on a matching staff service in this studio", async (change, before, after) => {
  const query = {
    eq: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValueOnce({ data: { id: "staff" }, error: null })
      .mockResolvedValueOnce({ data: null, error: null }),
  };
  db.update.mockReturnValue(query);
  const data = new FormData();
  data.set("id", "staff");
  data.set("active", change);
  data.set("studio_id", "another-studio");
  expect(await toggleServiceActiveAction(data)).toEqual({ ok: true });
  expect(query.eq.mock.calls).toEqual(expect.arrayContaining([
    ["id", "staff"], ["studio_id", "test-studio"], ["active", false], ["staff_booking", before],
  ]));
  expect(db.update.mock.calls[0][0]).toMatchObject({ staff_booking: after });
  expect(db.update.mock.calls[0][0]).not.toHaveProperty("active");
  expect(await toggleServiceActiveAction(data)).toMatchObject({ ok: false, error: expect.stringContaining("Reload") });
});
