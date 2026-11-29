// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// Codex P2 on #1879: after a Save or Discard the registry marks the key "no draft". New text typed afterwards is a NEW draft and must not be
// dropped by a remount because of that old marker.
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { useNoteDraft } = await import("@/lib/note-drafts/use-note-draft");
const { latestDraft, resetDraftRegistry } = await import("@/lib/note-drafts/draft-registry");

const key = { clientId: "c1", kind: "consultation" as const, target: "new" };
const actions = { scope: "p1:s1", save: vi.fn(async () => ({ status: "error" as const })), discard: async () => ({ ok: true }), peek: async () => ({ ok: true, draft: null }) };

describe("useNoteDraft", () => {
  afterEach(() => resetDraftRegistry());

  it("text typed after settle() is a new draft: a remount still sees it", async () => {
    let api!: ReturnType<typeof useNoteDraft>;
    const Probe = () => {
      api = useNoteDraft(key, null, actions, true);
      return null;
    };
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(createElement(Probe)));
    api.settle(); // the real note was saved: the registry says "no draft"
    expect(latestDraft(key, null, "p1:s1")).toBeNull();
    await act(async () => api.change({ body: "a new draft after the save" }));
    expect(latestDraft(key, null, "p1:s1")?.fields).toEqual({ body: "a new draft after the save" });
    await act(async () => root.unmount());
  });

  it("with enabled=false nothing is registered", async () => {
    let api!: ReturnType<typeof useNoteDraft>;
    const Probe = () => {
      api = useNoteDraft(key, null, actions, false);
      return null;
    };
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    await act(async () => api.change({ body: "typed" }));
    expect(latestDraft(key, null, "p1:s1")).toBeNull();
    await act(async () => root.unmount());
  });





  it("autosave off (enabled=false): an inert API, NO entry, and another page's retained text is untouched", async () => {
    const other = { clientId: "c9", kind: "consultation" as const, target: "new" };
    const held = vi.fn(async () => ({ status: "error" as const }));
    let on!: ReturnType<typeof useNoteDraft>;
    let off!: ReturnType<typeof useNoteDraft>;
    const On = () => {
      on = useNoteDraft(other, null, { ...actions, save: held }, true);
      return null;
    };
    const Off = () => {
      off = useNoteDraft(key, null, actions, false);
      return null;
    };
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(On)));
    await act(async () => on.change({ body: "retained on another page" }));
    await act(async () => root.render(createElement(Off)));
    expect(off.state.phase).toBe("idle");
    expect(off.generation()).toBeNull();
    expect(await off.discard()).toBe(true); // a no-op, not a server call
    expect(latestDraft(other, null, "p1:s1")?.fields).toEqual({ body: "retained on another page" });
    await act(async () => root.unmount());
  });

  it("Strict Mode: mount, cleanup, mount keeps the same saver and the held text", async () => {
    const { StrictMode } = await import("react");
    const k = { clientId: "c1", kind: "consultation" as const, target: "strict-1" };
    let api!: ReturnType<typeof useNoteDraft>;
    const Probe = () => {
      api = useNoteDraft(k, null, actions, true);
      return null;
    };
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(StrictMode, null, createElement(Probe))));
    await act(async () => api.change({ body: "typed under strict mode" }));
    expect(latestDraft(k, null, "p1:s1")?.fields).toEqual({ body: "typed under strict mode" });
    expect(api.generation()).toMatch(/^[0-9a-f-]{36}$/);
    await act(async () => root.unmount());
  });
});
