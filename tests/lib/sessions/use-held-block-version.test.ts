// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { useHeldBlockVersion } from "@/lib/sessions/use-held-block-version";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let seen: { version: string | null; adopt: (t: string) => void };
function Probe({ prop }: { prop: string | null }) {
  const [version, adopt] = useHeldBlockVersion(prop);
  seen = { version, adopt };
  return null;
}
let host: HTMLElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;
const render = async (prop: string | null) => {
  if (!host) {
    host = document.createElement("div");
    root = createRoot(host);
  }
  await act(async () => root!.render(createElement(Probe, { prop })));
};
afterEach(() => {
  act(() => root?.unmount());
  host = root = null;
});
describe("the held block version", () => {
  it("starts at the version the editor opened at", async () => {
    await render("v1");
    expect(seen.version).toBe("v1");
  });
  it("a revalidated, NEWER prop is not adopted (a concurrent edit stays refusable)", async () => {
    await render("v1");
    await render("v3");
    expect(seen.version).toBe("v1");
  });
  it("the identity write's own returned token IS adopted, and survives a later revalidated prop", async () => {
    await render("v1");
    await act(async () => seen.adopt("v2"));
    expect(seen.version).toBe("v2");
    await render("v2");
    await render("v4");
    expect(seen.version).toBe("v2");
  });
});
