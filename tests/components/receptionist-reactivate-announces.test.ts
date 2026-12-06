// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

const { createElement, act, useState } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ReceptionistActiveForm } = await import("@/app/(app)/settings/team/ReceptionistActiveForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounts: HTMLElement[] = [];
afterEach(() => { mounts.splice(0).forEach((m) => m.remove()); });

function mountRow(announce: boolean) {
  const action = vi.fn(async (_fd: FormData) => undefined);
  function Team() {
    const [active, setActive] = useState(false);
    return createElement("div", null,
      createElement("p", { id: "team-live", role: "status" }),
      createElement("ul", null, createElement("li", { key: "r" },
        active
          ? createElement("button", { type: "button" }, "Deactivate")
          : createElement(ReceptionistActiveForm, {
              action: async (fd: FormData) => { await action(fd); setActive(true); return undefined as never; },
              receptionistId: "r1", name: "Sam", active: false, ...(announce ? { announceId: "team-live" } : {}),
            }))));
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  mounts.push(host);
  act(() => createRoot(host).render(createElement(Team)));
  return host;
}

async function reactivate(host: HTMLElement) {
  await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
}

describe("ReceptionistActiveForm: the Reactivate confirmation survives the row swap", () => {
  it("is announced in the live region after the row is replaced by the Deactivate control", async () => {
    const host = mountRow(true);
    await reactivate(host);
    expect(host.querySelector("form"), "the row really swapped").toBeNull();
    expect(host.textContent).toContain("Deactivate");
    expect(host.querySelector("#team-live")!.textContent).toBe("Reactivated Sam.");
  });
  it("negative control: without the live region the message lived in the unmounted form and is gone", async () => {
    const host = mountRow(false);
    await reactivate(host);
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector("#team-live")!.textContent).toBe("");
    expect(host.textContent).not.toContain("Reactivated Sam.");
  });
  it("the team page passes the live region's id, so the real row announces there", () => {
    expect(readFileSync("app/(app)/settings/team/page.tsx", "utf8")).toMatch(/<ReceptionistActiveForm [^>]*announceId="team-live"/);
  });
});
