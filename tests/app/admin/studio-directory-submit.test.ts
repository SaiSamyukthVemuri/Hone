// @vitest-environment jsdom
import { act, createElement } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { afterEach, expect, it, vi } from "vitest";
import StudiosPage from "@/app/admin/studios/page";
import { field, leavePage, startAfter } from "@/tests/helpers/slow-page";

vi.mock("@/lib/auth/require-platform-admin", () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock("@/lib/admin/studio-list-sign-in", () => ({ loadStudioListSignIns: async () => new Map() }));
vi.mock("@/lib/admin/studios", () => ({ loadStudios: async () => ({ studios: [], unread: [] }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));

afterEach(async () => {
  await leavePage();
  vi.unstubAllGlobals();
});

it("keeps the existing native directory search before and after the page starts", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const push = vi.fn();
  const drawn = createElement(AppRouterContext.Provider, { value: { push } as never },
    await StudiosPage({ searchParams: Promise.resolve({ q: "Original", page: "4" }) }),
  );
  const answers = { q: "Studio + Co", status: "active", plan: "free", sort: "newest" };
  const submit = () => {
    const form = field<HTMLFormElement>("form[role=search]");
    expect(form.getAttribute("action")).toBe("/admin/studios");
    expect(form.method).toBe("get");
    expect(Object.fromEntries(new FormData(form))).toEqual(answers);
    const event = new Event("submit", { bubbles: true, cancelable: true });
    expect(form.dispatchEvent(event)).toBe(true);
    expect(push).not.toHaveBeenCalled();
  };
  await startAfter(drawn, () => {
    expect(field("input[name=q]").value).toBe("Original");
    for (const [name, value] of Object.entries(answers)) field<HTMLInputElement | HTMLSelectElement>(`[name=${name}]`).value = value;
    submit();
  });
  await act(async () => { submit(); });
});
