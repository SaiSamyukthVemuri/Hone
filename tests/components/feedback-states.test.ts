// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState, SuccessState } from "@/components/ui/feedback-state";
import { STATUS_TONE } from "@/components/ui/status-tone";

const page = (el: Parameters<typeof renderToStaticMarkup>[0]) => new DOMParser().parseFromString(renderToStaticMarkup(el), "text/html").body;

describe("ErrorState", () => {
  it("is announced, and retries with a button or a link", () => {
    const button = page(createElement(ErrorState, { title: "Payments could not be loaded.", retry: { onRetry: vi.fn() } }));
    expect(button.querySelector('[role="alert"]')!.textContent).toBe("Payments could not be loaded.Try again");
    expect(button.querySelector("button")!.disabled).toBe(false);
    const link = page(createElement(ErrorState, { title: "Could not load.", retry: { href: "/dashboard" }, retryLabel: "Reload" }));
    expect(link.querySelector("a")!.getAttribute("href")).toBe("/dashboard");
  });

  it("cannot be retried twice at once", () => {
    const busy = page(createElement(ErrorState, { title: "Could not load.", retry: { onRetry: vi.fn(), pending: true } }));
    expect(busy.querySelector("button")!.disabled).toBe(true);
    expect(busy.querySelector("button")!.getAttribute("aria-busy")).toBe("true");
  });

  it("offers nothing to press when there is no retry", () => {
    expect(page(createElement(ErrorState, { title: "Could not load." })).querySelector("a,button")).toBeNull();
  });
});

describe("SuccessState", () => {
  it.each(["inline", "page"] as const)("%s: a tick and words, announced politely, and the tick can be replaced", (size) => {
    const plain = page(createElement(SuccessState, { title: "Saved.", size }));
    expect(plain.querySelector('[role="status"]')!.textContent).toBe("Saved.");
    expect(plain.querySelectorAll("svg")).toHaveLength(1);
    const custom = page(createElement(SuccessState, { title: "Saved.", size, mark: createElement("i", { id: "mark" }) }));
    expect(custom.querySelector("svg")).toBeNull();
    expect(custom.querySelector("#mark")).not.toBeNull();
  });
});

describe("EmptyState", () => {
  it("drops its own box inside a panel", () => {
    const box = (inset: boolean) => page(createElement(EmptyState, { title: "No one is waiting.", description: "Requests appear here.", inset })).firstElementChild!.className;
    expect(box(false)).toMatch(/\bborder\b/);
    expect(box(true)).not.toMatch(/\bborder\b|\bbg-/);
  });
});

describe("STATUS_TONE", () => {
  it("never paints something that needs a person grey", () => {
    for (const s of ["needs_action", "waiting", "near_limit", "overdue", "failed", "refused", "over_limit"] as const) expect(STATUS_TONE[s], s).toMatch(/warning|danger/);
  });
});
