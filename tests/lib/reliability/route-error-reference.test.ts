import { describe, expect, it } from "vitest";
import {
  errorDigest,
  MAX_NEXT_ERROR_DIGEST,
  NEXT_ERROR_DIGEST_PATTERN,
  safeErrorReference,
  shouldReportRouteErrorFromClient,
} from "@/lib/reliability/route-error-reference";

describe("safeErrorReference — the shapes Next.js actually produces", () => {
  it("accepts a plain server digest", () => {
    expect(safeErrorReference("3142859661")).toBe("3142859661");
    expect(safeErrorReference("0")).toBe("0");
  });

  it("accepts a digest carrying Next's internal error code suffix", () => {
    expect(safeErrorReference("3142859661@E394")).toBe("3142859661@E394");
  });

  it("trims incidental whitespace rather than rejecting the digest", () => {
    expect(safeErrorReference("  3142859661  ")).toBe("3142859661");
  });
});

describe("safeErrorReference — everything else yields NO reference", () => {
  it("rejects absence, so the UI renders no line instead of 'undefined'", () => {
    expect(safeErrorReference(undefined)).toBeNull();
    expect(safeErrorReference(null)).toBeNull();
    expect(safeErrorReference("")).toBeNull();
    expect(safeErrorReference("   ")).toBeNull();
  });

  it("rejects non-strings, which JSON transport can deliver", () => {
    expect(safeErrorReference(12345)).toBeNull();
    expect(safeErrorReference({ digest: "1" })).toBeNull();
    expect(safeErrorReference(["1"])).toBeNull();
    expect(safeErrorReference(true)).toBeNull();
  });

  it("rejects Next's well-known routing digests, which carry a destination", () => {
    expect(safeErrorReference("NEXT_REDIRECT;replace;/login;307;")).toBeNull();
    expect(
      safeErrorReference("NEXT_REDIRECT;push;/no-access?reason=multiple-studios;307;"),
    ).toBeNull();
    expect(safeErrorReference("NEXT_HTTP_ERROR_FALLBACK;404")).toBeNull();
    expect(safeErrorReference("DYNAMIC_SERVER_USAGE")).toBeNull();
  });

  it("rejects anything that could carry PII or raw error text", () => {
    expect(safeErrorReference("chloe@example.com")).toBeNull();
    expect(safeErrorReference("Failed to load clients: permission denied")).toBeNull();
    expect(safeErrorReference("https://alhhybgqdmcdyzpybykj.supabase.co/rest/v1/clients")).toBeNull();
    expect(safeErrorReference("d9b4f0e2-1c3a-4f5b-8e7d-2a1b3c4d5e6f")).toBeNull();
    expect(safeErrorReference("sk_live_51H8xyzAbCdEf")).toBeNull();
    expect(safeErrorReference("<script>alert(1)</script>")).toBeNull();
  });

  it("rejects a numeric value larger than Next can produce", () => {
    expect(MAX_NEXT_ERROR_DIGEST).toBe(4294967295);
    expect(safeErrorReference("4294967295")).toBe("4294967295");
    expect(safeErrorReference("4294967296")).toBeNull();
    expect(safeErrorReference("4111111111111111")).toBeNull();
    expect(safeErrorReference("90071992547409910")).toBeNull();
    expect(safeErrorReference("1".repeat(11))).toBeNull();
    expect(safeErrorReference("1".repeat(20))).toBeNull();
  });

  it("rejects a zero-padded value, which Number.toString never produces", () => {
    expect(safeErrorReference("0411111111")).toBeNull();
    expect(safeErrorReference("0000000001")).toBeNull();
    expect(safeErrorReference("0")).toBe("0");
  });

  it("still accepts every digest Next CAN generate, so support keeps a reference", () => {
    for (const value of [0, 1, 42, 999999999, 2969792940, MAX_NEXT_ERROR_DIGEST]) {
      const digest = String(value);
      expect(safeErrorReference(digest), digest).toBe(digest);
      expect(safeErrorReference(`${digest}@E394`), digest).toBe(`${digest}@E394`);
    }
  });

  it("the pattern is anchored, so a valid digest cannot smuggle a suffix", () => {
    expect(NEXT_ERROR_DIGEST_PATTERN.test("3142859661 and then some")).toBe(false);
    expect(NEXT_ERROR_DIGEST_PATTERN.test("3142859661\nchloe@example.com")).toBe(false);
    expect(safeErrorReference("3142859661;/login")).toBeNull();
  });
});

describe("errorDigest — reading a digest off a non-Error throw", () => {
  it("returns undefined instead of throwing for a non-object thrown value", () => {
    for (const thrown of [null, undefined, "a thrown string", 42, true, Symbol("s")]) {
      expect(() => errorDigest(thrown), String(thrown)).not.toThrow();
      expect(errorDigest(thrown), String(thrown)).toBeUndefined();
    }
  });

  it("still reads the digest off a real Error", () => {
    expect(errorDigest(Object.assign(new Error("boom"), { digest: "42" }))).toBe("42");
    expect(errorDigest({ digest: "3142859661" })).toBe("3142859661");
    expect(errorDigest(new Error("boom"))).toBeUndefined();
  });

  it("composes with safeErrorReference so a non-Error throw shows no reference", () => {
    for (const thrown of [null, undefined, "text", 0]) {
      expect(safeErrorReference(errorDigest(thrown)), String(thrown)).toBeNull();
    }
  });

  it("survives a digest accessor that throws", () => {
    const hostile = {
      get digest(): string {
        throw new Error("accessor exploded");
      },
    };
    expect(() => errorDigest(hostile)).not.toThrow();
    expect(errorDigest(hostile)).toBeUndefined();
    expect(safeErrorReference(errorDigest(hostile))).toBeNull();
  });

  it("survives a revoked Proxy", () => {
    const { proxy, revoke } = Proxy.revocable({ digest: "42" }, {});
    revoke();
    expect(typeof proxy, "typeof does not trap, so the guard cannot rely on it").toBe(
      "object",
    );
    expect(() => errorDigest(proxy)).not.toThrow();
    expect(errorDigest(proxy)).toBeUndefined();
  });

  it("survives a Proxy whose get trap throws", () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error("trap exploded");
        },
      },
    );
    expect(() => errorDigest(trap)).not.toThrow();
    expect(errorDigest(trap)).toBeUndefined();
  });

  it("the reporting decision uses the SAME guarded read, so it cannot throw either", () => {
    const hostile = {
      get digest(): string {
        throw new Error("accessor exploded");
      },
    };
    const { proxy, revoke } = Proxy.revocable({ digest: "42" }, {});
    revoke();
    for (const value of [hostile, proxy]) {
      expect(() => shouldReportRouteErrorFromClient(value)).not.toThrow();
      expect(shouldReportRouteErrorFromClient(value)).toBe(true);
    }
  });
});

describe("shouldReportRouteErrorFromClient — no double reporting, no lost reports", () => {
  it("does NOT report a server-originated error", () => {
    expect(shouldReportRouteErrorFromClient({ digest: "3142859661" })).toBe(false);
    expect(shouldReportRouteErrorFromClient({ digest: "3142859661@E394" })).toBe(false);
    const withDigest = Object.assign(new Error("boom"), { digest: "42" });
    expect(shouldReportRouteErrorFromClient(withDigest)).toBe(false);
  });

  it("DOES report a browser-raised error", () => {
    expect(shouldReportRouteErrorFromClient(new Error("boom"))).toBe(true);
    expect(shouldReportRouteErrorFromClient({})).toBe(true);
    expect(shouldReportRouteErrorFromClient({ digest: undefined })).toBe(true);
  });

  it("reports when the digest is present but empty or not a string", () => {
    expect(shouldReportRouteErrorFromClient({ digest: "" })).toBe(true);
    expect(shouldReportRouteErrorFromClient({ digest: "   " })).toBe(true);
    expect(shouldReportRouteErrorFromClient({ digest: 42 })).toBe(true);
    expect(shouldReportRouteErrorFromClient({ digest: null })).toBe(true);
  });

  it("reports for a non-object thrown value rather than staying silent", () => {
    expect(shouldReportRouteErrorFromClient(null)).toBe(true);
    expect(shouldReportRouteErrorFromClient(undefined)).toBe(true);
    expect(shouldReportRouteErrorFromClient("a thrown string")).toBe(true);
  });

  it("a reportable digest and a displayable digest are decided independently", () => {
    const routing = { digest: "NEXT_REDIRECT;replace;/login;307;" };
    expect(safeErrorReference(routing.digest)).toBeNull();
    expect(shouldReportRouteErrorFromClient(routing)).toBe(false);
  });
});
