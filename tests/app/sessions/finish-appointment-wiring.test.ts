import { describe, expect, it, vi } from "vitest";
import { runPostcareSend } from "@/app/(app)/calendar/postcare-send-presenter";
const code = (src: string) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n");
describe("durable postcare success", () => {
  it("...and on the provider-accepted/unrecorded outcome, but NOT on a plain failure", async () => {
    const run = async (result: unknown) => {
      const refresh = vi.fn();
      await runPostcareSend(
        { send: async () => result as never, refresh },
        new FormData(),
      );
      return refresh.mock.calls.length;
    };
    expect(await run({ ok: true })).toBe(1);
    expect(
      await run({
        ok: false,
        code: "provider_sent_status_unrecorded",
        error: "provider accepted; not recorded",
      }),
    ).toBe(1);
    expect(await run({ ok: false, error: "Appointment not found." })).toBe(0);
  });
});
