import { beforeEach, expect, vi } from "vitest";
import { LEGACY_SID, LEGACY_TOKEN } from "@/tests/fixtures/twilio-accounts";

/** A provider fake for tests about SENDING: the sender's question for an earlier STOP is answered "none", every other request goes to `send`. */
export function withNoProviderStop<A extends [unknown, RequestInit?]>(send: (...args: A) => Promise<Response>) {
  return (...args: A): Promise<Response> =>
    (args[1]?.method ?? "GET") === "GET" && String(args[0]).includes("/Messages.json?From=")
      ? Promise.resolve(new Response(JSON.stringify({ messages: [], next_page_uri: null })))
      : send(...args);
}

export function stubEmptyProviderStopHistory() {
  beforeEach(() => {
    const unexpected = vi.fn<typeof fetch>().mockRejectedValue(new Error("Unexpected request during a STOP check"));
    vi.stubGlobal("fetch", withNoProviderStop(unexpected));
    vi.stubEnv("TWILIO_ACCOUNT_SID", LEGACY_SID);
    vi.stubEnv("TWILIO_AUTH_TOKEN", LEGACY_TOKEN);
    return () => {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      expect(unexpected).not.toHaveBeenCalled();
    };
  });
}
