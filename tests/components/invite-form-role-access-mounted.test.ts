// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
vi.mock("@/app/(app)/settings/team/actions", () => ({ invitePractitionerAction: vi.fn() }));
vi.mock("@/components/settings/unsaved-changes", () => ({ useUnsavedChangesGuard: () => {} }));
const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { InviteForm } = await import("@/app/(app)/settings/team/InviteForm");
const { roleAccessByRole } = await import("@/lib/team/role-access");
const { invitePractitionerAction } = await import("@/app/(app)/settings/team/actions");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const gates = (on: boolean) => ({ clientBilling: on, moneyReports: on, blockTime: on, ownHours: on, studioSettings: on, team: on, studioDownload: on });
const roleAccess = roleAccessByRole({ deskOpen: true, gates: { owner: gates(true), practitioner: gates(false) }, settingsPages: { owner: ["Team"], practitioner: ["Profile"] } });

let root: ReturnType<typeof createRoot> | null = null;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

async function mount(props: Parameters<typeof InviteForm>[0]) {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(createElement(InviteForm, props)));
  return host;
}
const shown = (host: HTMLElement) => host.querySelector<HTMLElement>('[data-testid="role-access-preview"]');

it("shows what the chosen role can see before the invite is created, and follows the choice", async () => {
  const host = await mount({ receptionistInvites: "available", roleAccess });
  expect(shown(host)?.dataset.role).toBe("practitioner");
  const select = host.querySelector("select")!;
  for (const role of ["receptionist", "owner", "practitioner"] as const) {
    await act(async () => {
      select.value = role;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(shown(host)?.dataset.role).toBe(role);
    expect(host.querySelector('[role="status"]')?.textContent).toBe(roleAccess[role].summary);
  }
  const submit = host.querySelector('button[type="submit"]')!;
  expect(shown(host)!.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(invitePractitionerAction).not.toHaveBeenCalled();
});

it("still lets the owner invite when the preview could not be worked out", async () => {
  const host = await mount({ receptionistInvites: "available", roleAccess: null });
  expect(shown(host)).toBeNull();
  expect(host.textContent).toContain("We could not work out what this role can see.");
  expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(false);
});
