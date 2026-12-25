import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
import { waitingForInsurer } from "@/lib/insurance/waiting";
import { visitCopay } from "@/lib/billing/visit-payments";

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => { rpc.mockReset(); log = vi.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => log.mockRestore());
const waiting = () => waitingForInsurer({ rpc }, "s1", ["a1", "a2"]);

describe("visits that wait for an insurer", () => {
  it("are listed", async () => {
    rpc.mockResolvedValue({ data: ["a2"], error: null });
    expect(await waiting()).toEqual({ ok: true, visits: new Set(["a2"]) });
  });
  it.each(["PGRST202", "42883"])("are none where the database has no such function (%s)", async (code) => {
    rpc.mockResolvedValue({ data: null, error: { code } });
    expect(await waiting()).toEqual({ ok: true, visits: new Set() });
    expect(log).not.toHaveBeenCalled();
  });
  it.each(["57014", "42501", "XX000"])("could not be read on any other failure (%s)", async (code) => {
    rpc.mockResolvedValue({ data: null, error: { code } });
    expect(await waiting()).toEqual({ ok: false });
  });
  it("could not be read when the request itself fails", async () => {
    rpc.mockRejectedValue(new Error("offline"));
    expect(await waiting()).toEqual({ ok: false });
  });
});

describe("the client's part of a visit", () => {
  it("is the copay, unknown, or no insurance", async () => {
    rpc.mockResolvedValueOnce({ data: [{ covered: true, copay_cents: 3000 }], error: null });
    expect(await visitCopay("s1", "a1")).toEqual({ copayCents: 3000 });
    rpc.mockResolvedValueOnce({ data: [{ covered: true, copay_cents: null }], error: null });
    expect(await visitCopay("s1", "a1")).toEqual({ copayCents: null });
    rpc.mockResolvedValueOnce({ data: [{ covered: false, copay_cents: 3000 }], error: null });
    expect(await visitCopay("s1", "a1")).toBeNull();
  });
  it("is no insurance where the database has no such function", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    expect(await visitCopay("s1", "a1")).toBeNull();
  });
  it("is never read as no insurance after a failure", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { code: "57014" } });
    expect(await visitCopay("s1", "a1")).toBe("unreadable");
    rpc.mockRejectedValueOnce(new Error("offline"));
    expect(await visitCopay("s1", "a1")).toBe("unreadable");
  });
});
