// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { useDialogKeyboard } from "@/components/use-dialog-keyboard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Panel({ open }: { open: boolean }) {
  const { panelRef } = useDialogKeyboard<HTMLDivElement>({ open, onClose: () => undefined });
  return open ? createElement("div", { ref: panelRef, tabIndex: -1 }, "A window") : null;
}
const confirm = (open: boolean): ReactNode =>
  createElement(ConfirmDialog, { open, title: "Check out?", description: "One question", confirmLabel: "Yes", onConfirm: () => undefined, onCancel: () => undefined } as Parameters<typeof ConfirmDialog>[0]);

afterEach(() => {
  document.body.replaceChildren();
});

describe("a window that closes gives the focus back and leaves the page where it stands", () => {
  for (const [name, view] of [["ConfirmDialog", confirm], ["useDialogKeyboard", (open: boolean) => createElement(Panel, { open })]] as const) {
    it(name, () => {
      const opener = document.body.appendChild(document.createElement("button"));
      const root = createRoot(document.body.appendChild(document.createElement("div")));
      opener.focus();
      act(() => root.render(view(true)));
      expect(document.activeElement).not.toBe(opener);
      const focus = vi.spyOn(opener, "focus");
      act(() => root.render(view(false)));
      expect(document.activeElement).toBe(opener);
      expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
      act(() => root.unmount());
    });
  }
});
