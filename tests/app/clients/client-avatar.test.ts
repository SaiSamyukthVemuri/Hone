// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientAvatar, PhotoGroup, StaffPhotoScope } from "@/app/(app)/clients/ClientAvatar";
import { ContactLinks } from "@/app/(app)/clients/ContactLinks";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/app/(app)/clients/id-photo-actions", () => ({ changeClientIdPhoto: save }));

describe("client contacts", () => {
  it("offers direct phone and email links without inserting new mail headers", () => {
    const html = renderToStaticMarkup(h(ContactLinks, { phone: "+1 (416) 555-0102", email: "a+b@example.org" }));
    expect(html).toContain('href="tel:+14165550102"');
    expect(html).toContain('href="mailto:a%2Bb@example.org"');
    expect(renderToStaticMarkup(h(ContactLinks, { email: " ", phone: null }))).toBe("");
    expect(renderToStaticMarkup(h(ContactLinks, { email: "a@example.org\nbcc:bad" }))).not.toContain("mailto:");
  });
});

describe("staff profile photo", () => {
  const host = document.createElement("div");
  let root: ReturnType<typeof createRoot>;
  const request = vi.fn();
  const view = (enabled: boolean) => h(StaffPhotoScope, {
    enabled,
    children: h(PhotoGroup, {
      ids: ["one", "two"],
      children: [
        h(ClientAvatar, { key: "one", name: "One Client", id: "one", editable: true }),
        h(ClientAvatar, { key: "two", name: "Two Client", id: "two" }),
      ],
    }),
  });
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("fetch", request);
    request.mockResolvedValue({ ok: true, json: async () => ({
      versions: { one: "v1" }, wording: { version: "v1", wording: "Approved wording", wording_sha256: "hash" },
    }) });
    root = createRoot(host);
    document.body.append(host);
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value() { this.open = true; } },
      close: { configurable: true, value() { this.open = false; } },
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });
  it("keeps initials without requests while disabled", async () => {
    await act(async () => root.render(view(false)));
    expect(request).not.toHaveBeenCalled();
    expect(host.textContent).toBe("OCTC");
    expect(host.querySelector("button")).toBeNull();
  });
  it("batches the directory, falls back on failure, and requires confirmation before removal", async () => {
    await act(async () => root.render(view(true)));
    expect(request).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll("img")).toHaveLength(1);
    act(() => { host.querySelector("img")!.dispatchEvent(new Event("error")); });
    expect(host.querySelector("img")).toBeNull();
    act(() => host.querySelector("button")!.click());
    expect(host.textContent).toContain("Approved wording");
    expect(host.querySelector("form")!.checkValidity()).toBe(false);
    act(() => Array.from(host.querySelectorAll("button")).find(b => b.textContent === "Remove photo")!.click());
    expect(save).not.toHaveBeenCalled();
    save.mockResolvedValue({ error: null });
    await act(async () => { host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(); });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].get("operation")).toBe("remove");
    expect(save.mock.calls[0][0].get("client")).toBe("one");
    expect(request).toHaveBeenCalledTimes(2);
  });
});
