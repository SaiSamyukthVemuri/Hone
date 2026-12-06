import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DeferredReadError,
  requireLoadedForTab,
} from "@/app/(app)/clients/[id]/deferred-reads";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("requireLoadedForTab", () => {
  it("is silent when every read the tab renders was loaded", () => {
    expect(() =>
      requireLoadedForTab("notes", { notes: { personalNotes: true } }),
    ).not.toThrow();
  });

  it("throws naming the tab and the read when a gate stopped covering it", () => {
    expect(() =>
      requireLoadedForTab("notes", { notes: { personalNotes: false } }),
    ).toThrow(DeferredReadError);
    try {
      requireLoadedForTab("notes", { notes: { personalNotes: false } });
      expect.unreachable("the invariant must throw");
    } catch (err) {
      expect((err as Error).message).toContain('"notes"');
      expect((err as Error).message).toContain("personalNotes");
    }
  });

  it("reports EVERY deferred read, not only the first", () => {
    try {
      requireLoadedForTab("overview", {
        overview: { overviewOnlyReads: false, intake: true, portalMessages: false },
      });
      expect.unreachable("the invariant must throw");
    } catch (err) {
      const message = (err as Error).message;
      expect(message).toContain("overviewOnlyReads");
      expect(message).toContain("portalMessages");
      expect(message).not.toContain("intake");
    }
  });

  it("checks only the active tab, so another tab's deferral is not an error", () => {
    expect(() =>
      requireLoadedForTab("notes", {
        notes: { personalNotes: true },
        treatment: { treatmentPlans: false },
      }),
    ).not.toThrow();
  });

  it("does not check a tab the contract says nothing about", () => {
    expect(() => requireLoadedForTab("health", { notes: { personalNotes: false } })).not.toThrow();
  });

  it("carries read names and the tab, and nothing else", () => {
    try {
      requireLoadedForTab("messages", { messages: { portalMessageReplies: false } });
      expect.unreachable("the invariant must throw");
    } catch (err) {
      const message = (err as Error).message;
      const allowed = /^[A-Za-z0-9 ."',:;()/-]+$/;
      expect(allowed.test(message)).toBe(true);
      expect(message).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    }
  });

  it("returns immediately in production, so no practitioner can ever see it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const production = await import("@/app/(app)/clients/[id]/deferred-reads");
    expect(() =>
      production.requireLoadedForTab("notes", { notes: { personalNotes: false } }),
    ).not.toThrow();
  });
});
