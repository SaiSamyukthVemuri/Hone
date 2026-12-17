import { describe, expect, it } from "vitest";
import { bookingThreadRoot, threadHeaders } from "@/lib/email/render/threading";

const from = "Northside Electrolysis <bookings@mail.example.com>";

describe("email threading headers", () => {
  it("every send gets its own Message-ID on the sender's domain", () => {
    const a = threadHeaders({ from, appointmentId: "appt-1" });
    const b = threadHeaders({ from, appointmentId: "appt-1" });
    expect(a["Message-ID"]).toMatch(/^<[0-9a-f-]{36}@mail\.example\.com>$/);
    expect(a["Message-ID"]).not.toBe(b["Message-ID"]);
  });

  it("one booking's emails share a References root; separate bookings never do", () => {
    const a1 = threadHeaders({ from, appointmentId: "appt-1" });
    const a2 = threadHeaders({ from, appointmentId: "appt-1" });
    const b1 = threadHeaders({ from, appointmentId: "appt-2" });
    expect(a1.References).toBe(a2.References);
    expect(a1.References).not.toBe(b1.References);
    expect(a1.References).not.toContain("appt-1");
  });

  it("never sets In-Reply-To, and an email with no booking references nothing", () => {
    const h = threadHeaders({ from, appointmentId: null });
    expect(Object.keys(h)).toEqual(["Message-ID"]);
    expect(Object.keys(threadHeaders({ from, appointmentId: "appt-1" }))).not.toContain("In-Reply-To");
  });

  it("refuses a sender without a usable domain", () => {
    expect(() => bookingThreadRoot("appt-1", "no-domain")).toThrow();
  });
});
