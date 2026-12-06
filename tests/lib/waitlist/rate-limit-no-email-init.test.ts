import { describe, expect, it, vi } from "vitest";

describe("a rate-limited action's module graph is free of email initialization", () => {
  it("importing lib/rate-limit/public emits no Resend initialization warning", async () => {
    const warnings: string[] = [];
    const spy = vi
      .spyOn(console, "warn")
      .mockImplementation((...args: unknown[]) => {
        warnings.push(args.map(String).join(" "));
      });
    try {
      await import("@/lib/rate-limit/public");
    } finally {
      spy.mockRestore();
    }
    expect(warnings.join("\n")).not.toContain("RESEND_API_KEY not set");
  });

  it("the email client is not in the graph at all", async () => {
    let clientLoaded = false;
    vi.doMock("@/lib/email/client", () => {
      clientLoaded = true;
      return { resend: null, FROM_ADDRESS: "", getResendTransport: () => null };
    });
    vi.resetModules();
    await import("@/lib/rate-limit/public");
    expect(clientLoaded).toBe(false);
    vi.doUnmock("@/lib/email/client");
    vi.resetModules();
  });
});
