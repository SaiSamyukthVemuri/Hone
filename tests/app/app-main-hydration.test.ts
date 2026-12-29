// @vitest-environment jsdom
import { createElement, startTransition } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AppMain } from "@/app/(app)/AppMain";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));

it("keeps the server-rendered main when page content suspends during hydration", async () => {
  const host = document.createElement("div");
  const mounted = Promise.withResolvers<void>();
  const page = createElement("div", { ref: () => { mounted.resolve(); } }, "Dashboard");
  host.innerHTML = renderToString(createElement(AppMain, { children: page }));
  const main = host.querySelector("main");
  expect(main).not.toBeNull();

  const { promise, resolve } = Promise.withResolvers<typeof page>();
  const then = promise.then.bind(promise);
  vi.spyOn(promise, "then").mockImplementationOnce((...args) => {
    queueMicrotask(() => resolve(page));
    return then(...args);
  });

  const onRecoverableError = vi.fn();
  let root: Root | undefined;
  try {
    startTransition(() => {
      root = hydrateRoot(host, createElement(AppMain, { children: promise }), { onRecoverableError });
    });
    await mounted.promise;
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(host.querySelector("main")).toBe(main);
  } finally {
    root?.unmount();
  }
});
