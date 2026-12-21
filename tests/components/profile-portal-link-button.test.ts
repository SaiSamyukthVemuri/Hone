// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { ReactNode } from "react";

const action = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/app/(app)/clients/[id]/portal-link-actions", () => ({ sendPortalLinkAction: (fd: FormData) => action.fn(fd) }));
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: ({ href, children, ...rest }: { href: string; children?: ReactNode }) => react.createElement("a", { href, ...rest }, children),
    useLinkStatus: () => ({ pending: false }),
  };
});

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ProfilePortalLinkButton } = await import("@/app/(app)/clients/[id]/ProfilePortalLinkButton");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounts: HTMLElement[] = [];
afterEach(() => {
  mounts.splice(0).forEach((m) => m.remove());
  action.fn.mockReset();
});
function mount(props: { clientHasEmail?: boolean; portalEnabled?: boolean } = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounts.push(host);
  act(() =>
    createRoot(host).render(
      createElement(ProfilePortalLinkButton, { clientId: "c-1", clientHasEmail: props.clientHasEmail ?? true, portalEnabled: props.portalEnabled ?? true }),
    ),
  );
  return host;
}
const btn = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('[data-testid="profile-send-portal-link"]')!;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe("HON-303: Send portal link in the client profile header", () => {
  it("sends through the existing action with this client's id and shows success", async () => {
    action.fn.mockResolvedValue({ ok: true });
    const host = mount();
    await act(async () => btn(host).click());
    await settle();
    expect(action.fn).toHaveBeenCalledTimes(1);
    expect((action.fn.mock.calls[0][0] as FormData).get("client_id")).toBe("c-1");
    expect(host.querySelector('[data-testid="profile-portal-link-sent"]')?.textContent).toBe("Portal link sent.");
    expect(btn(host).disabled).toBe(false);
  });
  it("is disabled and busy while sending, and a burst of clicks sends once", async () => {
    let resolve!: (v: unknown) => void;
    action.fn.mockReturnValue(new Promise((r) => { resolve = r; }));
    const host = mount();
    await act(async () => {
      btn(host).click();
      btn(host).click();
      btn(host).click();
    });
    expect(action.fn).toHaveBeenCalledTimes(1);
    expect(btn(host).disabled).toBe(true);
    expect(btn(host).getAttribute("aria-busy")).toBe("true");
    await act(async () => btn(host).click());
    expect(action.fn).toHaveBeenCalledTimes(1);
    await act(async () => resolve({ ok: true }));
    await settle();
    expect(btn(host).disabled).toBe(false);
  });
  it("shows the action's refusal (the existing rate limit) and allows another try", async () => {
    action.fn.mockResolvedValue({ ok: false, error: "Too many portal links sent to this client recently. Please try again later." });
    const host = mount();
    await act(async () => btn(host).click());
    await settle();
    expect(host.querySelector('[data-testid="profile-portal-link-error"]')?.textContent).toContain("Too many portal links");
    expect(host.querySelector('[data-testid="profile-portal-link-sent"]')).toBeNull();
    action.fn.mockResolvedValue({ ok: true });
    await act(async () => btn(host).click());
    await settle();
    expect(action.fn).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[data-testid="profile-portal-link-error"]')).toBeNull();
  });
  it("a thrown request is a plain failure message, never a stuck control", async () => {
    action.fn.mockRejectedValue(new Error("network"));
    const host = mount();
    await act(async () => btn(host).click());
    await settle();
    expect(host.querySelector('[data-testid="profile-portal-link-error"]')?.textContent).toBe("Could not send portal link. Please try again.");
    expect(btn(host).disabled).toBe(false);
  });
  it("portal off: says so, the control is disabled, nothing is sent", async () => {
    const host = mount({ portalEnabled: false });
    expect(host.querySelector('[data-testid="profile-portal-link-off"]')?.textContent).toBe("Client portal is off for your studio.");
    const b = host.querySelector("button")!;
    expect(b.disabled).toBe(true);
    await act(async () => b.click());
    expect(action.fn).not.toHaveBeenCalled();
  });
  it("a long message never widens the button or pushes the header row", async () => {
    action.fn.mockResolvedValue({ ok: false, error: "Too many portal links sent to this client recently. Please try again later." });
    const sent = mount();
    await act(async () => btn(sent).click());
    await settle();
    const note = sent.querySelector('[data-testid="profile-portal-link-error"]')!.parentElement!;
    const off = mount({ portalEnabled: false }).querySelector('[data-testid="profile-portal-link-off"]')!;
    for (const el of [note, off]) {
      expect(el.classList.contains("w-0")).toBe(true);
      expect(el.classList.contains("min-w-full")).toBe(true);
    }
  });
  it("no email: offers a direct way to add one instead of a send", () => {
    const host = mount({ clientHasEmail: false });
    const link = host.querySelector<HTMLAnchorElement>('[data-testid="profile-portal-link-add-email"]')!;
    expect(link.getAttribute("href")).toBe("/clients/c-1/edit");
    expect(link.textContent).toContain("Add email for portal");
    const note = host.querySelector(`#${link.getAttribute("aria-describedby")}`);
    expect(note?.textContent).toBe("No email on file, so no portal link can be sent.");
    expect(host.querySelector('[data-testid="profile-send-portal-link"]')).toBeNull();
    expect(action.fn).not.toHaveBeenCalled();
  });
});

describe("HON-303: placement and permission on the profile page", () => {
  const page = readFileSync("app/(app)/clients/[id]/page.tsx", "utf8");
  const header = page.slice(page.indexOf('data-testid="client-profile-header"'), page.indexOf("<ProfileTabBar"));
  it("sits in the header, outside every tab condition, so it shows on every tab", () => {
    expect(header).toContain("<ProfilePortalLinkButton");
    expect(header).not.toMatch(/activeTab ===/);
  });
  it("on a phone, a message under the button does not stretch the control beside it", () => {
    expect(header).toMatch(/data-testid="client-profile-actions"\s*className="grid w-full grid-cols-2 items-start /);
  });
  it("renders only for a viewer the action would accept (active practitioner), with the studio's portal policy", () => {
    expect(header).toMatch(/\{practitioner\.active && \(\s*<ProfilePortalLinkButton/);
    expect(header).toMatch(/portalEnabled=\{clientSelfServicePolicyFromStudio\(studio\)\.portal\}/);
  });
  it("reuses the existing sender: no second action, no new auth path", () => {
    const hook = readFileSync("app/(app)/clients/[id]/use-portal-link-send.ts", "utf8");
    expect(hook).toMatch(/import \{ sendPortalLinkAction \} from "\.\/portal-link-actions"/);
    expect(hook).not.toMatch(/magic-link|createAdminClient|fetch\(/);
  });
  it("the Messages tab sender is still on the Messages tab", () => {
    expect(page).toMatch(/activeTab === "messages" && \(\s*<MessagesTab[\s\S]*?portalAccess=\{\{/);
  });
});
