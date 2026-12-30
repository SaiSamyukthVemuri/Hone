// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PortalMessagesCard } from "@/components/portal-messages-card";

type Props = ComponentProps<typeof PortalMessagesCard>;
const at = "2026-03-01T10:00:00Z";
const delivery = { archived_at: null, notification_email_sent_at: at, notification_email_error: null };
const message: Props["messages"][number] = {
  ...delivery,
  id: "m1",
  subject: "Follow-up",
  body: "Original message",
  status: "published",
  created_by_practitioner_id: "p1",
  published_at: at,
  client_reviewed_at: null,
};
const reply = {
  ...delivery,
  id: "r1",
  message_id: message.id,
  body: "Original reply",
  created_at: at,
  practitioner_seen_at: null,
};

let host: HTMLElement;
let root: Root;
let props: Props;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  props = {
    clientId: "c1",
    clientName: "Client",
    clientHasEmail: true,
    clientIsArchived: false,
    practitionerNames: { p1: "Sender" },
    messages: [message],
    replies: [reply],
    createAction: async () => ({ ok: false, error: "Send failed" }),
    archiveAction: async () => ({ ok: true }),
    markReplySeenAction: vi.fn(),
  };
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(update: Partial<Props> = {}) {
  props = { ...props, ...update };
  act(() => root.render(createElement(PortalMessagesCard, props)));
}
function button(label: string) {
  return [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
}
function edit(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("edits a draft without rereading unchanged messages or replies", () => {
  const readMessage = vi.fn(() => message.body);
  const readReply = vi.fn(() => reply.body);
  render({
    messages: [{ ...message, get body() { return readMessage(); } }],
    replies: [{ ...reply, get body() { return readReply(); } }],
  });
  expect(readMessage).toHaveBeenCalled();
  expect(readReply).toHaveBeenCalled();
  act(() => button("+ New message").click());
  readMessage.mockClear();
  readReply.mockClear();
  edit(host.querySelector<HTMLInputElement>('input[type="text"]')!, "Subject");
  edit(host.querySelector("textarea")!, "Draft");
  expect(host.textContent).toContain("5 / 5000");
  expect(readMessage).not.toHaveBeenCalled();
  expect(readReply).not.toHaveBeenCalled();
});

it("updates the conversation and uses the latest client and mark-seen action", async () => {
  render();
  render({ messages: [{ ...message, body: "Updated message" }] });
  expect(host.textContent).toContain("Updated message");
  render({ replies: [{ ...reply, body: "Updated reply" }] });
  expect(host.textContent).toContain("Updated reply");
  render({ practitionerNames: { p1: "New sender" } });
  expect(host.textContent).toContain("by New sender");
  render({ clientId: "c2" });
  expect(host.querySelector<HTMLInputElement>('[name="client_id"]')!.value).toBe("c2");
  const markSeen = vi.fn<Props["markReplySeenAction"]>(async () => undefined);
  render({ markReplySeenAction: markSeen });
  await act(async () => button("Mark seen").click());
  expect(markSeen).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(markSeen.mock.calls[0][0])).toEqual({ client_id: "c2", reply_id: "r1" });
  render({ replies: [{ ...reply, practitioner_seen_at: at }] });
  expect(host.textContent).not.toContain("Mark seen");
  expect(host.textContent).not.toContain("unseen reply");
});

it("keeps the archive target through a failed action and restores the controls", async () => {
  let finish!: (result: { ok: false; error: string }) => void;
  const archive = vi.fn<Props["archiveAction"]>(() => new Promise((resolve) => { finish = resolve; }));
  render({ messages: [{ ...message, id: "m2" }, message] });
  act(() => button("Archive").click());
  render({ archiveAction: archive });
  await act(async () => button("Archive message").click());
  expect(button("Archive").disabled).toBe(true);
  expect(Object.fromEntries(archive.mock.calls[0][0])).toEqual({ client_id: "c1", message_id: "m2" });
  await act(async () => finish({ ok: false, error: "Archive failed" }));
  expect(host.querySelector('[role="alertdialog"] [role="alert"]')!.textContent).toBe("Archive failed");
  expect(button("Archive").disabled).toBe(false);
  archive.mockResolvedValueOnce({ ok: true });
  await act(async () => button("Archive message").click());
  expect(archive.mock.calls[1][0].get("message_id")).toBe("m2");
  expect(host.querySelector('[role="alertdialog"]')).toBeNull();
  expect(document.activeElement).toBe(host.querySelector("h2"));
});
