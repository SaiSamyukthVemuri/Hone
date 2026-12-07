import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SetupStateNotice } from "@/app/(app)/dashboard/setup-state-notice";
import type { SetupCardState } from "@/lib/dashboard/setup-card-model";

const html = (state: SetupCardState) => renderToStaticMarkup(createElement(SetupStateNotice, { state }));

describe("SetupStateNotice", () => {

  it("other states render nothing here (the checklist card owns them)", () => {
    for (const kind of ["hidden", "unknown"] as const) expect(html({ kind })).toBe("");
    expect(html({ kind: "incomplete", remaining: 1, next: null, listMayBeIncomplete: false })).toBe("");
  });
});
