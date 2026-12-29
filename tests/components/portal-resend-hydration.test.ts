// @vitest-environment jsdom
import { act, createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { RequestNewLink } from "@/app/portal/verify/[token]/RequestNewLink";

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/app/portal/verify/[token]/actions", () => ({ requestReplacementPortalLink: send }));

it("prevents a native no-referrer submit until hydrated and submits exactly once through the action", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const link = createElement(RequestNewLink, { token: "s".repeat(43), submissionId: "test-request" });
  let root: ReturnType<typeof hydrateRoot> | undefined;
  try {
    host.innerHTML = renderToString(link);
    const button = host.querySelector("button")!;
    expect(button.disabled).toBe(true);
    button.click();
    expect(send).not.toHaveBeenCalled();
    await act(async () => { root = hydrateRoot(host, link); });
    expect(button.disabled).toBe(false);
    let finish!: () => void;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve("requested"); }));
    await act(async () => { button.click(); });
    expect(button.disabled).toBe(true);
    button.click();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1].get("token")).toBe("s".repeat(43));
    await act(async () => { finish(); });
    expect(host.querySelector("h2")?.textContent).toBe("Check your email");
  } finally {
    await act(async () => root?.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
