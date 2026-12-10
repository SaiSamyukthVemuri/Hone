import { describe, expect, it } from "vitest";
import { createElement } from "react";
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
  it("sits on the toast layer and carries no entrance animation", () => {
    const html = view(1);
    expect(html).toContain("z-45");
    expect(html).not.toMatch(/animate-|transition-(all|transform|opacity)/);
  });
});

describe("the provider hosts exactly one toast region", () => {
  it("one live region even though the bell renders twice", () => {
    const html = renderToStaticMarkup(
      createElement(NotificationsProvider, {
        initialPersistedUnread: 1,
        computedUnread: 0,
        renderRevision: 1,
        children: [createElement(NotificationsBell, { key: "a", unread: 0 }), createElement(NotificationsBell, { key: "b", unread: 0 })],
      }),
    );
    expect(html.match(/data-testid="notification-toast-region"/g)).toHaveLength(1);
  });
});
