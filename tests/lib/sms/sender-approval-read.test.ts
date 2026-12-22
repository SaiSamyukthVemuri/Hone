import { expect, it, vi } from "vitest";
import { readOwnSenderReading } from "@/lib/sms/sender-approval-read";

vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: async () => ({ ok: true, source: "shared" }) }));
vi.mock("@/lib/sms/studio-pause", () => ({ readStudioSmsPauseState: async () => "running" }));
vi.mock("@/lib/sms/twilio", () => ({ outboundSmsFence: () => ({ allowed: false }) }));

it.each(["error", "rejection", "success"])("shared fallback with registration %s", async (mode) => {
  const rpc = async () => {
    if (mode === "rejection") throw new Error("offline");
    return mode === "error" ? { data: null, error: { code: "timeout" } }
      : { data: { senders: [], registrations: [] }, error: null };
  };
  const reading = await readOwnSenderReading({ rpc } as never, "studio", "+18445550123");
  expect(reading.approval).toBe(mode === "success" ? "pending" : "unknown");
  expect(reading.reason).toBeNull();
});
