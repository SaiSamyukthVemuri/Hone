// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
const action = vi.hoisted(() => ({ invitePractitionerAction: vi.fn() }));
vi.mock("@/app/(app)/settings/team/actions", () => action);
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { InviteForm } = await import("@/app/(app)/settings/team/InviteForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  action.invitePractitionerAction.mockReset();
});
async function mountAndSubmit(email: string) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(InviteForm, { signInOrigin: "https://studio.example.test" } as never)));
  const input = host.querySelector('input[type="email"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, email);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    host!.querySelector("form")!.requestSubmit();
  });
}

describe("the invite form says what it does (UX-TEAM-01, UX-TEAM-02)", () => {
  it("the share message speaks to the teammate and links this environment's sign-in page", async () => {
    action.invitePractitionerAction.mockResolvedValue({ ok: true, email: "new.person@example.com", emailed: true });
    await mountAndSubmit("new.person@example.com");
    const message = host!.querySelector("#invite-share-message")?.textContent ?? "";
    expect(message).not.toMatch(/^Tell /);
    expect(message).not.toMatch(/hone\.care/);
    expect(message).toContain("https://studio.example.test/login");
    expect(message).toContain("new.person@example.com");
    expect(message).toMatch(/\byou\b/i);
    expect(message).not.toMatch(/automatically/);
    expect(message).toMatch(/accept the invitation/);
  });

  it("says the email went only when the email provider took it", async () => {
    action.invitePractitionerAction.mockResolvedValue({ ok: true, email: "new.person@example.com", emailed: true });
    await mountAndSubmit("new.person@example.com");
    const status = host!.querySelector('[role="status"]')?.textContent ?? "";
    expect(status).toContain("Invite created for new.person@example.com.");
    expect(status).toMatch(/We emailed them/);
    expect(status).not.toMatch(/could not confirm/i);
  });

  it("an email that did not go is said plainly, and the owner is told to share the message", async () => {
    action.invitePractitionerAction.mockResolvedValue({ ok: true, email: "new.person@example.com", emailed: false });
    await mountAndSubmit("new.person@example.com");
    const status = host!.querySelector('[role="status"]')?.textContent ?? "";
    expect(status).toContain("Invite created for new.person@example.com.");
    expect(status).not.toMatch(/We emailed them/);
    expect(status).toMatch(/could not confirm that the invitation email was sent/);
    expect(status).toMatch(/Send them the message below yourself/);
    expect(host!.querySelector("#invite-share-message")?.textContent).toContain("/login");
  });

  it("the team page does not deny the email it sends, or promise joining without accepting", () => {
    const page = readFileSync(join(process.cwd(), "app/(app)/settings/team/page.tsx"), "utf8").replace(/\s+/g, " ");
    expect(page).not.toMatch(/send the email automatically/);
    expect(page).toMatch(/We email your teammate a sign-in link/);
    expect(page).toMatch(/accept the invitation/);
  });

  it("the button never claims to be sending while it only creates the invite", async () => {
    action.invitePractitionerAction.mockReturnValue(new Promise(() => undefined));
    await mountAndSubmit("new.person@example.com");
    const label = host!.querySelector('button[type="submit"]')?.textContent ?? "";
    expect(label).not.toMatch(/send/i);
    expect(label).toMatch(/Creating invite/);
  });

  it("a refusal is announced", async () => {
    action.invitePractitionerAction.mockResolvedValue({ ok: false, error: "That address is already on the team." });
    await mountAndSubmit("new.person@example.com");
    const alert = host!.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("That address is already on the team.");
  });

  it("the team page passes the canonical app origin, never the browser's host", () => {
    const page = readFileSync(join(process.cwd(), "app/(app)/settings/team/page.tsx"), "utf8");
    expect(page).toMatch(/<InviteForm[^>]*signInOrigin=\{getRequiredAppOrigin\(\)\}/);
    const form = readFileSync(join(process.cwd(), "app/(app)/settings/team/InviteForm.tsx"), "utf8");
    expect(form).not.toMatch(/window\.location/);
  });

  it("Revoke does not say the invitation was sent", () => {
    const page = readFileSync(join(process.cwd(), "app/(app)/settings/team/page.tsx"), "utf8");
    expect(page).not.toMatch(/The invitation sent to/);
    expect(page).toMatch(/The invitation for \$\{inv\.email\} will stop working/);
  });
});
