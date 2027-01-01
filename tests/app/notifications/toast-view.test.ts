import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard", useRouter: () => ({ refresh: () => {} }) }));
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NotificationToastView } from "@/app/(app)/NotificationToast";
import { NotificationsBell } from "@/app/(app)/NotificationsBell";
import { NotificationsProvider } from "@/app/(app)/NotificationsProvider";

const view = (count: number) =>
  renderToStaticMarkup(createElement(NotificationToastView, { count, onDismiss: () => {} }));

describe("the new-notification toast", () => {
  it("keeps an empty polite live region mounted when there is nothing to announce", () => {
    const html = view(0);
    expect(html).toMatch(/<div[^>]*role="status"[^>]*aria-live="polite"[^>]*><\/div>/);
    expect(html).not.toContain("<button");
    expect(html).not.toContain("href=");
  });
  it("says how many arrived, links to the list and offers a labelled dismiss button", () => {
    const html = view(3);
    expect(html).toContain("3 new notifications");
    expect(html).toMatch(/<a[^>]*href="\/notifications"/);
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-label="Dismiss new notifications"/);
  });
  it("below md it keeps the bottom-right corner free for the calendar's add button, and returns there from md up", () => {
    const region = view(1).match(/data-testid="notification-toast-region"[^>]*class="([^"]*)"|class="([^"]*)"[^>]*data-testid="notification-toast-region"/);
    const classes = (region?.[1] ?? region?.[2] ?? "").split(" ");
    expect(classes).toContain("right-24");
    expect(classes).toContain("md:right-[max(1rem,env(safe-area-inset-right))]");
    expect(classes).not.toContain("right-[max(1rem,env(safe-area-inset-right))]");
  });
  it("sits on the toast layer and carries no entrance animation", () => {
    const html = view(1);
    expect(html).toContain("z-45");
    expect(html).not.toMatch(/animate-|transition-(all|transform|opacity)/);
  });
});

describe("the provider hosts exactly one toast region", () => {
  it("one live region even though the bell renders twice", () => {
    const props: ComponentProps<typeof NotificationsProvider> = {
      viewer: "v", initialPersistedUnread: 1,
      computedUnread: 0,
      renderRevision: 1,
      children: [createElement(NotificationsBell, { key: "a", unread: 0 }), createElement(NotificationsBell, { key: "b", unread: 0 })],
    };
    const html = renderToStaticMarkup(createElement(NotificationsProvider, props));
    expect(html.match(/data-testid="notification-toast-region"/g)).toHaveLength(1);
  });
});
