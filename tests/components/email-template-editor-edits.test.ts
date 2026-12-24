// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ template: [] as unknown[], branding: [] as unknown[], refresh: 0, templateResult: { ok: true } as unknown, hold: null as Promise<void> | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => { calls.refresh += 1; } }) }));
vi.mock("@/app/(app)/settings/messages/email-templates/editor-actions", () => ({
  saveBrandingAction: vi.fn(async (input: unknown) => { calls.branding.push(input); return { ok: true, revision: 40 + calls.branding.length }; }),
  saveTemplateDraftAction: vi.fn(async (input: unknown) => { calls.template.push(input); if (calls.hold) await calls.hold; return calls.templateResult; }),
  discardTemplateDraftAction: vi.fn(),
  publishTemplateDraftAction: vi.fn(),
  restoreTemplateDefaultAction: vi.fn(),
  revertTemplateAction: vi.fn(),
}));
vi.mock("@/app/(app)/settings/messages/email-templates/actions", () => ({ sendTestEmailAction: vi.fn() }));
vi.mock("@/app/(app)/settings/messages/email-templates/logo-actions", () => ({ uploadEmailLogoAction: vi.fn(), removeEmailLogoAction: vi.fn() }));

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { TemplateEditor } = await import("@/app/(app)/settings/messages/email-templates/TemplateEditor");
const { TEMPLATES } = await import("@/lib/email/render/registry");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };

const mounts: HTMLElement[] = [];
afterEach(() => {
  mounts.splice(0).forEach((m) => m.remove());
  calls.template.length = 0;
  calls.branding.length = 0;
  calls.refresh = 0;
  calls.templateResult = { ok: true };
  calls.hold = null;
});

function mount(templateKey: keyof typeof TEMPLATES = "appointment_reminder", draftVersion = 0) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounts.push(host);
  act(() =>
    createRoot(host).render(
      createElement(TemplateEditor, {
        templateKey,
        path: "/settings/messages/email-templates",
        initialContent: TEMPLATES[templateKey].defaultContent(),
        draftVersion,
        publishedVersion: 0,
        publishedIsDefault: true,
        unreadable: false,
        history: [],
        brandingHistory: [],
        brandingRevision: 0,
        brandingHasDraft: false,
        initialBranding: {},
        logoUrl: null,
        studio: { name: "Sample Studio", timezone: "America/Toronto", address: null, contactEmail: null },
        assetOrigin: null,
        testRecipients: [],
        qaSamples: false,
      }),
    ),
  );
  return host;
}

const byLabel = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll("label")].find((l) => l.textContent?.includes(text))!.querySelector("input, textarea") as HTMLInputElement;
const button = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });

function type(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("email template editor", () => {
  it("inserting a booking detail keeps edits made after the field was focused", async () => {
    const host = mount();
    const subject = byLabel(host, "Subject");
    act(() => { subject.focus(); subject.dispatchEvent(new FocusEvent("focusin", { bubbles: true })); });
    const contact = byLabel(host, "Studio contact details");
    act(() => contact.click());
    act(() => button(host, "Studio name").click());
    await act(async () => button(host, "Save draft").click());
    await settle();
    const saved = calls.template[0] as { content: { footer: { contact: boolean }; subject: { type: string; key?: string }[] } };
    expect(saved.content.footer.contact).toBe(false);
    expect(saved.content.subject.some((n) => n.type === "field" && n.key === "studio.name")).toBe(true);
  });

  it("keeps the wording on screen when branding saves but the wording does not", async () => {
    calls.templateResult = { ok: false, reason: "invalid" };
    const host = mount();
    act(() => type(byLabel(host, "Studio name"), "Sample Studio Team"));
    const subject = byLabel(host, "Subject");
    act(() => type(subject, "My own subject"));
    await act(async () => button(host, "Save draft").click());
    await settle();
    expect(calls.branding).toHaveLength(1);
    expect(calls.refresh).toBe(0);
    expect(host.textContent).toContain("Your branding was saved, but your wording wasn't");
    expect(byLabel(host, "Subject").value).toBe("My own subject");
    calls.templateResult = { ok: true };
    await act(async () => button(host, "Save draft").click());
    await settle();
    expect(calls.branding, "branding is not saved twice").toHaveLength(1);
    expect(calls.refresh).toBe(1);
  });

  it("after branding saves and the wording does not, the next branding save uses the new branding revision", async () => {
    calls.templateResult = { ok: false, reason: "invalid" };
    const host = mount();
    act(() => type(byLabel(host, "Studio name"), "Sample Studio Team"));
    act(() => type(byLabel(host, "Subject"), "My own subject"));
    await act(async () => button(host, "Save draft").click());
    await settle();
    expect(calls.branding[0]).toMatchObject({ expectedRevision: 0 });
    act(() => type(byLabel(host, "Studio name"), "Sample Studio Team Two"));
    calls.templateResult = { ok: true };
    await act(async () => button(host, "Save draft").click());
    await settle();
    expect(calls.branding[1], "the revision branding saved last time, not the one the page loaded with").toMatchObject({ expectedRevision: 41 });
    expect(calls.template).toHaveLength(2);
  });

  it("says what to shorten while a message is too long to save", () => {
    const host = mount();
    const message = byLabel(host, "Message");
    act(() => type(message, Array.from({ length: 51 }, (_, i) => `Line ${i}`).join("\n\n")));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("This message has 51 paragraphs. Shorten it to 50 or fewer to save.");
    expect(message.getAttribute("aria-invalid")).toBe("true");
    act(() => type(message, "Short again"));
    expect(message.getAttribute("aria-invalid")).toBeNull();
  });

  it("sends the published version the tab saw with every wording save", async () => {
    const host = mount();
    act(() => type(byLabel(host, "Subject"), "My own subject"));
    await act(async () => button(host, "Save draft").click());
    await settle();
    expect(calls.template[0]).toMatchObject({ expectedDraftVersion: 0, expectedPublishedVersion: 0 });
  });

  it("locks editing while a save is in flight, so nothing typed then is lost when the page refreshes", async () => {
    let release!: () => void;
    calls.hold = new Promise<void>((r) => { release = r; });
    const host = mount();
    act(() => type(byLabel(host, "Subject"), "My own subject"));
    await act(async () => button(host, "Save draft").click());
    const subject = byLabel(host, "Subject");
    expect(subject.matches(":disabled"), "the wording cannot change mid-save").toBe(true);
    expect(subject.closest("[inert]"), "nothing in the edit panel takes input mid-save").not.toBeNull();
    await act(async () => { release(); });
    await settle();
    expect(byLabel(host, "Subject").matches(":disabled")).toBe(false);
    expect(byLabel(host, "Subject").closest("[inert]")).toBeNull();
  });
});

describe("the branding save", () => {
  it("does not revalidate the page, so a refused wording save cannot remount the editor", async () => {
    const src = (await import("node:fs")).readFileSync("app/(app)/settings/messages/email-templates/editor-actions.ts", "utf8");
    const body = src.slice(src.indexOf("export async function saveBrandingAction"), src.indexOf("\nexport async function", src.indexOf("export async function saveBrandingAction") + 10));
    expect(body).toMatch(/write\("save_studio_email_branding", [\s\S]*\}, false\);/);
    expect(body).not.toMatch(/revalidatePath/);
  });

  it("shows the waitlist invitation's button and link as set by Hone, with no field to change them", () => {
    const host = mount("waitlist_invitation");
    const buttonRow = [...host.querySelectorAll("li")].find((li) => li.textContent?.includes("Main button"))!;
    expect(buttonRow.querySelector("input, textarea, [contenteditable]")).toBeNull();
    expect(buttonRow.textContent).toContain("Set by Hone. Each client gets their own link.");
    const frame = host.querySelector("iframe") as HTMLIFrameElement | null;
    expect(frame?.getAttribute("srcdoc") ?? host.innerHTML).toContain("This invitation expires");
  });

  it("captions the preview with the sample that fits the email", () => {
    expect(mount("waitlist_invitation").textContent).toContain("Preview uses a sample waitlist client. Nothing is sent.");
    expect(mount("appointment_reminder").textContent).toContain("Preview uses a sample booking. Nothing is sent.");
  });
});

describe("discarding an unpublished draft", () => {
  it("offers Discard unpublished changes inside the Version history panel, which opens on demand", () => {
    const host = mount("appointment_reminder", 3);
    const panel = [...host.querySelectorAll("details")].find((d) => d.querySelector("summary h2")?.textContent === "Version history")!;
    expect(panel.open).toBe(false);
    expect([...panel.querySelectorAll("button")].map((b) => b.textContent)).toContain("Discard unpublished changes");
  });

  it("offers no discard when there is nothing unpublished", () => {
    const host = mount();
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Discard unpublished changes");
  });
});
