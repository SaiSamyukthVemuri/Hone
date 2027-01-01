// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { QuickImport } from "@/app/(app)/settings/import/QuickImport";
import { field, leavePage, page, press, startAfter } from "@/tests/helpers/slow-page";

const onFile = vi.hoisted(() => [
  { id: "on-file-1", name: "Other Name", email: "same@example.test", phone: null, date_of_birth: null },
  { id: "on-file-2", name: "Another Name", email: null, phone: "4165550101", date_of_birth: null },
  { id: "on-file-3", name: "Same Person", email: null, phone: null, date_of_birth: "1990-01-02" },
  { id: "on-file-4", name: "Only Name", email: null, phone: null, date_of_birth: null },
]);
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "p1", active: true, role: "owner", user_id: "u1" },
    studio: { id: "s1" },
  }),
}));
vi.mock("@/lib/import/operator-assist", async (orig) => ({ ...(await orig<object>()), isImportOperator: async () => true }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => ({ select: () => ({ eq: async () => ({ data: onFile, error: null }) }) }) }),
}));

afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

it("says why each client or row will be skipped", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const text = [
    "client_name,email,phone,date_of_birth",
    "Email Match,same@example.test,,",
    "Phone Match,,4165550101,",
    "Same Person,,,1990-01-02",
    "Only Name,,,",
    "Brand New,new@example.test,,",
    ",nameless@example.test,,",
    `${"x".repeat(201)},,,`,
  ].join("\n");
  await startAfter(createElement(QuickImport, { template: "" }));
  act(() => {
    const box = field<HTMLTextAreaElement>("textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Preview import");

  const shown = [...page().querySelectorAll("li")].map((li) => [...li.querySelectorAll("span")].map((s) => s.textContent));
  expect(shown).toEqual([
    ["Email Match", "Skip (existing)", "Same email as a client already in Hone"],
    ["Phone Match", "Skip (existing)", "Same phone as a client already in Hone"],
    ["Same Person", "Skip (existing)", "Same name and date of birth as a client already in Hone"],
    ["Only Name", "Review", "· Possible existing client (same name)."],
    ["Brand New", "Create"],
  ]);
  expect(page().textContent).toContain("2 row(s) will not be imported. The name is missing or longer than 200 characters.");
  expect(page().innerHTML).not.toContain("on-file-");
});
