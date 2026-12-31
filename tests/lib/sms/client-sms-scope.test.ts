import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { readClientSmsScope } from "@/lib/sms/client-sms-scope";

const empty = { confirmations: false, reminder_24h: false, reminder_2h: false };
const confirmation = { ...empty, confirmations: true };

function client(data: unknown, error: unknown = null) {
  const rpc = vi.fn(async () => ({ data, error }));
  return { admin: { rpc } as unknown as SupabaseClient, rpc };
}

describe("studio-specific client SMS offers", () => {
  it.each(["", "x", "00000000-0000-0000-0000-000000000000", randomUUID() + " "])("does not query an invalid studio (%#)", async (id) => {
    const { admin, rpc } = client("ordinary");
    expect(await readClientSmsScope(admin, id)).toEqual("closed");
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["ordinary", confirmation, { ...empty, reminder_24h: true }, { ...empty, reminder_2h: true },
    { confirmations: true, reminder_24h: true, reminder_2h: true }])("honors the current scope (%#)", async (data) => {
    const { admin, rpc } = client(data);
    const id = randomUUID();
    expect(await readClientSmsScope(admin, id)).toEqual(data);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("client_sms_scope", { p_studio_id: id });
  });

  it.each([null, false, undefined, [], "paid", "sponsored", "closed", empty, [confirmation],
    { ...confirmation, changes: true }, { ...confirmation, owner: true }, { ...empty, confirmations: 1 },
    { ...empty, reminder_24h: "true" }, { ...empty, reminder_2h: null }, { confirmations: true },
  ])("closes on an unknown, empty or contradictory receipt (%#)", async (data) => {
    expect(await readClientSmsScope(client(data).admin, randomUUID())).toEqual("closed");
  });

  it("does not reuse a positive answer after another studio, pause or exception", async () => {
    const { admin, rpc } = client(confirmation);
    const studio = randomUUID();
    expect(await readClientSmsScope(admin, studio)).toEqual(confirmation);
    rpc.mockResolvedValueOnce({ data: "ordinary", error: { code: "PGRST202" } });
    expect(await readClientSmsScope(admin, randomUUID())).toEqual("closed");
    rpc.mockResolvedValueOnce({ data: "closed", error: null });
    expect(await readClientSmsScope(admin, studio)).toEqual("closed");
    rpc.mockRejectedValueOnce(new Error("unavailable"));
    expect(await readClientSmsScope(admin, studio)).toEqual("closed");
    expect(rpc).toHaveBeenCalledTimes(4);
  });
});
