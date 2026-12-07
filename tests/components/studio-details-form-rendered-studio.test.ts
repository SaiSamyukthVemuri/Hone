// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as FormData[]);
vi.mock("@/app/(app)/settings/studio/actions", () => ({
  updateStudioAction: vi.fn(async (fd: FormData) => {
    sent.push(fd);
    return { ok: true };
  }),
}));

const { createElement, act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { StudioSettingsForm } = await import("@/app/(app)/settings/studio/StudioSettingsForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounts: HTMLElement[] = [];
afterEach(() => {
  mounts.splice(0).forEach((m) => m.remove());
  sent.length = 0;
});

describe("the studio details form", () => {
  it("tells the server which studio the page was opened for", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    mounts.push(host);
    act(() =>
      createRoot(host).render(
        createElement(StudioSettingsForm, { studioId: "studio-a", initialName: "Studio A", initialLegalEntity: "", ownerEmail: "owner@example.test" }),
      ),
    );
    await act(async () => {
      host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].get("rendered_studio_id")).toBe("studio-a");
  });
});
