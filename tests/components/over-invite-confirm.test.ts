import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OVER_INVITE_CONFIRM_LABEL, OverInviteConfirm } from "@/components/waitlist/over-invite-confirm";
import { buildOverInvitePreview } from "@/lib/waitlist/over-invite-preview";

const render = (over: { fit?: number; extra?: number; n?: number; notice?: string | null } = {}) =>
  renderToStaticMarkup(
    createElement(OverInviteConfirm, {
      action: () => undefined,
      preview: buildOverInvitePreview({ fit: over.fit ?? 0, active: 3, expiringSoon: 6, extra: over.extra ?? 10 }),
      recipientChooser: createElement("div", { "data-testid": "stub-chooser" }),
      batchKey: "key-1",
      notice: over.notice ?? null,
    }),
  );

describe("OverInviteConfirm", () => {
  it("renders no entryId input of its own: the supplied chooser is the one source, so combining them never posts a person twice", () => {
    const stub = createElement("div", null, ...["e0", "e1", "e2"].map((id) => createElement("input", { key: id, type: "hidden", name: "entryId", value: id })));
    const h = renderToStaticMarkup(
      createElement(OverInviteConfirm, { action: () => undefined, preview: buildOverInvitePreview({ fit: 0, active: 0, expiringSoon: 0, extra: 3 }), recipientChooser: stub, batchKey: "k" }),
    );
    expect((h.match(/name="entryId"/g) ?? []).length).toBe(3);
    expect(render()).not.toMatch(/name="entryId"/);
    expect(render()).toContain("stub-chooser");
  });
  it("the confirmation is an explicit, unticked box with the agreed wording", () => {
    const h = render();
    expect(h).toContain(OVER_INVITE_CONFIRM_LABEL);
    expect(h).toMatch(/name="confirmed"/);
    expect(h).not.toMatch(/name="confirmed"[^>]*checked/);
  });
  it("carries what the owner saw and a batch key, so a re-check compares and a double submit is one batch", () => {
    const h = render({ fit: 0, extra: 10 });
    expect(h).toContain('name="batchKey" value="key-1"');
    expect(h).toContain('name="shownFit" value="0"');
    expect(h).toContain('name="shownActive" value="3"');
    expect(h).toContain('name="shownExtra" value="10"');
  });
  it("the expiring line is the studio-wide 24-hour wording, and a changed expiring count alone is not a reason to re-ask", async () => {
    expect(render({ fit: 2 })).toContain("across the studio expire within 24 hours");
    const { recheckBeforeSend } = await import("@/lib/waitlist/over-invite-batch");
    const a = buildOverInvitePreview({ fit: 2, active: 3, expiringSoon: 1, extra: 4 });
    const b = buildOverInvitePreview({ fit: 2, active: 3, expiringSoon: 9, extra: 4 });
    expect(recheckBeforeSend(a, b)).toBe("send");
  });
  it("carries EXACTLY the shown numbers and the batch key as hidden inputs, and nothing else (recipient ids are checkboxes, not hidden fields)", () => {
    const h = render({ fit: 3, extra: 4 });
    const names = [...h.matchAll(/<input[^>]*type="hidden"[^>]*>/g)].map((m) => /name="([^"]+)"/.exec(m[0])?.[1]).sort();
    expect(names).toEqual(["batchKey", "shownActive", "shownExtra", "shownFit"]);
    expect(h).not.toMatch(/name="(shownExpiring|expiringSoon|expiring)/i);
  });
});
