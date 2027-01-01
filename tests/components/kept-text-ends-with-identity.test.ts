// @vitest-environment jsdom
import { globSync, readFileSync } from "node:fs";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { BlockDraftScope } from "@/components/block-draft-scope";
import { EndIdentityForm } from "@/components/end-identity-form";
import { BLOCK_DRAFT_PREFIX, isBlockDraftScope } from "@/lib/sessions/block-draft-scope";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const kept = () => Object.keys(sessionStorage).filter((k) => k.startsWith(BLOCK_DRAFT_PREFIX));
const keep = (scope: string) => sessionStorage.setItem(`${BLOCK_DRAFT_PREFIX}${scope}|visit|area`, "typed");
afterEach(() => { sessionStorage.clear(); document.body.innerHTML = ""; });

async function show(el: ReturnType<typeof createElement>) {
  const host = document.body.appendChild(document.createElement("div"));
  await act(async () => createRoot(host).render(el));
  return host;
}

describe("text kept in the tab ends with the person and the studio", () => {
  it("another person or another studio removes it, the same one keeps it", async () => {
    keep("person-1:studio-1");
    await show(createElement(BlockDraftScope, { scope: "person-1:studio-1" }));
    expect(kept()).toHaveLength(1);
    await show(createElement(BlockDraftScope, { scope: "person-1:studio-2" }));
    expect(kept()).toEqual([]);
    keep("person-1:studio-2");
    await show(createElement(BlockDraftScope, { scope: "person-2:studio-2" }));
    expect(kept()).toEqual([]);
  });

  it("the shared sign-out form removes it before the action runs", async () => {
    keep("person-1:studio-1");
    let left = -1;
    const host = await show(createElement(EndIdentityForm, { action: async () => { left = kept().length; } } as never, createElement("button", null, "Sign out")));
    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(left).toBe(0);
    expect(isBlockDraftScope("person-1:studio-1")).toBe(false);
  });

  it("every form that signs out removes it, and both signed-in layouts name the person and studio", () => {
    const files = globSync("app/**/*.tsx").filter((f) => /action=\{signOut/.test(readFileSync(f, "utf8")));
    expect(files.sort((a, b) => a.localeCompare(b, "en"))).toEqual([
      "app/(app)/AccountMenu.tsx", "app/(app)/MobileMenu.tsx", "app/(auth)/accept-invitation/page.tsx", "app/(auth)/no-access/page.tsx",
      "app/(auth)/subscription-paused/page.tsx", "app/(desk)/layout.tsx", "app/admin/layout.tsx",
    ]);
    // Reception keeps no chart text, and its layout removes any that is there when it opens.
    for (const f of files.filter((name) => name !== "app/(desk)/layout.tsx")) {
      for (const form of readFileSync(f, "utf8").match(/<(?:form|EndIdentityForm)\b[^<]*action=\{signOut[\s\S]*?<\/(?:form|EndIdentityForm)>/g)!) {
        expect(form.startsWith("<EndIdentityForm") || form.includes("endBlockDrafts()"), f).toBe(true);
      }
    }
    for (const f of ["app/(app)/layout.tsx", "app/(desk)/layout.tsx"]) expect(readFileSync(f, "utf8"), f).toContain("<BlockDraftScope scope={draftScope(");
  });
});
