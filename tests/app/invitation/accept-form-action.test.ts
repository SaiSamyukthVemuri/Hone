import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
const A = "11111111-1111-4111-8111-111111111111";
const ctx = vi.hoisted(() => ({
  chosen: vi.fn(async () => null),
  zeroArg: vi.fn(async () => null),
  usedAction: null as unknown,
}));
vi.mock("@/app/(auth)/accept-invitation/actions", () => ({
  acceptInvitationAction: ctx.zeroArg,
  acceptChosenInvitationAction: ctx.chosen,
}));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useActionState: (action: unknown, initial: unknown) => {
      ctx.usedAction = action;
      return [initial, action, false];
    },
  };
});
const { AcceptForm } = await import("@/app/(auth)/accept-invitation/AcceptForm");
const render = (invitationId?: string) =>
  renderToStaticMarkup(createElement(AcceptForm, { studioName: "Studio A", role: "practitioner", invitationId }));
beforeEach(() => {
  ctx.usedAction = null;
  ctx.chosen.mockClear();
  ctx.zeroArg.mockClear();
});
describe("AcceptForm submits through the action that matches what it shows", () => {
  it("with an invitation id, it submits through acceptChosenInvitationAction carrying that id", () => {
    const html = render(A);
    expect(ctx.usedAction).toBe(ctx.chosen);
    expect(html).toMatch(new RegExp(`<input[^>]*name="invitation_id"[^>]*value="${A}"`));
  });
  it("without an id (before 0447), it submits through the zero-argument accept and posts no id", () => {
    const html = render();
    expect(ctx.usedAction).toBe(ctx.zeroArg);
    expect(html).not.toContain('name="invitation_id"');
  });
});
