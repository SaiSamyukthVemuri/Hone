import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { NewClientReadiness } from "@/lib/booking/new-client-readiness";

// HON-65: for a staff-managed clinic (both HON-47 self-service settings off) the
// dashboard's booking-setup card must say what it is about: the ONLINE booking
// page. "Before you can take a new client" reads as if staff cannot book. The
// blockers, links and the unknown/ready states are unchanged.

const notReady = {
  status: "not_ready",
  blockers: [{ key: "services", label: "Add an active service", href: "/settings/services" }],
  unavailable: [],
} as unknown as NewClientReadiness;

async function render(staffManaged?: boolean, readiness: NewClientReadiness = notReady) {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { BookingSetupCard } = await import("@/app/(app)/dashboard/BookingSetupCard");
  return renderToStaticMarkup(BookingSetupCard({ readiness, staffManaged }) as never) ?? "";
}

describe("BookingSetupCard heading by posture", () => {
  it("ready still renders nothing, and unknown keeps its own heading, in both postures", async () => {
    const ready = { status: "ready" } as unknown as NewClientReadiness;
    const unknown = { status: "unknown", unavailable: ["services"] } as unknown as NewClientReadiness;
    expect(await render(true, ready)).toBe("");
    expect(await render(true, unknown)).toContain("We could not check your booking setup");
  });
});

describe("wiring", () => {
  it("the stack passes the posture it already reads to the card", () => {
    const stack = readFileSync("app/(app)/dashboard/secondary-stack.tsx", "utf8");
    expect(stack).toMatch(/<BookingSetupCard[^>]*staffManaged=\{staffManaged\}/);
  });
});
