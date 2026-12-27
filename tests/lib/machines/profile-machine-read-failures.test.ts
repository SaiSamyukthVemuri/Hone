import { afterEach, expect, it, vi } from "vitest";
import { readMachineSetups } from "@/lib/machines/profile-machine-setups";
import type { MachineDb } from "@/lib/machines/machine-queries";

const native = { id: "private-block", session_id: "private-session", machine_profile_id: "test-profile", machine_mode_key: "mode" };
const second = { ...native, id: "second" };
const legacy = { ...native, id: "legacy", machine_profile_id: null };
const log = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

afterEach(() => { vi.restoreAllMocks(); });

it("keeps the profile usable when the machine connection fails and logs only a safe classification", async () => {
  const messages = log();
  const connect = vi.fn(async () => { throw Object.assign(new Error("private credentials"), { code: "ETIMEDOUT" }); });
  const result = await readMachineSetups([native, second, native, legacy], connect);
  expect([...result]).toEqual([[native.id, "unavailable"], [second.id, "unavailable"]]);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(messages).toHaveBeenCalledTimes(1);
  expect(JSON.parse(messages.mock.calls[0][0])).toEqual({
    event: "profile_machine_read_failed", stage: "connect", errorClass: "timeout",
  });
});

it("retains independent answers, deduplicates blocks and bounds repeated failure logging", async () => {
  const messages = log();
  const rpc = vi.fn(async (_name: string, args: { p_block_id: string }) => {
    if (args.p_block_id === second.id) return { data: [], error: null, status: 200 };
    throw new TypeError("private client data");
  });
  const result = await readMachineSetups([native, native, second, { ...native, id: "third" }], async () => ({ rpc }) as unknown as MachineDb);
  expect(rpc).toHaveBeenCalledTimes(3);
  expect(result.get(native.id)).toBe("unavailable");
  expect(result.get("third")).toBe("unavailable");
  expect(result.has(second.id)).toBe(false);
  expect(messages).toHaveBeenCalledTimes(1);
  expect(JSON.parse(messages.mock.calls[0][0])).toEqual({
    event: "profile_machine_read_failed", stage: "read", errorClass: "type_error",
  });
});

it("keeps a refused read unavailable without double reporting it", async () => {
  const messages = log();
  const rpc = async () => ({ data: null, error: { code: "42501", message: "private" }, status: 403 });
  const result = await readMachineSetups([native], async () => ({ rpc }) as unknown as MachineDb);
  expect(result.get(native.id)).toBe("unavailable");
  expect(messages).toHaveBeenCalledTimes(1);
  expect(JSON.parse(messages.mock.calls[0][0]).event).toBe("machine_readings_read_failed");
  expect(JSON.stringify(messages.mock.calls)).not.toContain("private");
});

it("does not let a logger failure take down the profile", async () => {
  log().mockImplementation(() => { throw new Error("logger failed"); });
  const result = await readMachineSetups([native], async () => { throw new Error("offline"); });
  expect(result.get(native.id)).toBe("unavailable");
});
