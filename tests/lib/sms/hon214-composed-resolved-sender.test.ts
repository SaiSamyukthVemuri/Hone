import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { isSmsDestinationBlocked, type SmsSenderIdentity } from "@/lib/sms/destination-block";

// HON-214 composed onto the per-studio sender chain: every destination check uses the sender the studio actually
// texts from (resolveStudioSmsSender), never the platform default, so a US studio's own toll-free number still
// texts its US clients and a 30034 block is keyed on the number that sent the text.

const SEND_PATHS = ["lib/sms/send-appointment.ts", "lib/waitlist/delivery/sms.ts", "lib/waitlist/delivery/join-ack-sms.ts"];
const PAGES = ["app/(app)/calendar/[id]/page.tsx", "app/(app)/clients/[id]/page.tsx"];

function fnBody(src: string, name: string): string {
  const start = src.indexOf(`async function ${name}(`);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = src.indexOf("\nasync function ", start + 1);
  const nextExport = src.indexOf("\nexport ", start + 1);
  const end = [next, nextExport].filter((i) => i > 0).sort((a, b) => a - b)[0] ?? src.length;
  return src.slice(start, end);
}

describe("the composed send paths use the resolved studio sender", () => {
  it("no send path or page reads the platform sender", () => {
    for (const file of [...SEND_PATHS, ...PAGES]) expect(readFileSync(file, "utf8"), file).not.toMatch(/platformSmsSender/);
  });

  it("sendReminder and sendOne each declare one sender, the resolved one, before the destination check", () => {
    const src = readFileSync("lib/sms/send-appointment.ts", "utf8");
    for (const name of ["sendReminder", "sendOne"]) {
      const body = fnBody(src, name);
      expect(body.match(/const sender = /g), name).toHaveLength(1);
      expect(body, name).toMatch(/const sender = await resolveStudioSmsSender\(args\.admin, args\.studio\.id\);/);
      const resolved = body.indexOf("resolveStudioSmsSender");
      const check = body.indexOf("isSmsDestinationBlocked(");
      expect(check, name).toBeGreaterThan(resolved);
      expect(body, name).toMatch(/isSmsDestinationBlocked\(args\.admin, \{ studioId: args\.studio\.id, to: [\w.]+, sender \}\)/);
    }
  });

  it("the waitlist senders check the destination with the resolved sender", () => {
    for (const file of SEND_PATHS.slice(1)) {
      const src = readFileSync(file, "utf8");
      expect(src.indexOf("isSmsDestinationBlocked("), file).toBeGreaterThan(src.indexOf("resolveStudioSmsSender(args.admin"));
    }
  });
});

describe("the destination check follows the studio's own sender", () => {
  const notBlocked = { rpc: async () => ({ data: false, error: null }) } as unknown as SupabaseClient;
  const usClient = "+12125550123";
  const caClient = "+14165550123";
  const usTollFree: SmsSenderIdentity = { messagingServiceSid: "MG" + "a".repeat(32), senderE164: "+18335550100" };
  const caShared: SmsSenderIdentity = { messagingServiceSid: null, senderE164: "+16045550100" };

  it("a US studio's own toll-free number texts a US client", async () => {
    expect(await isSmsDestinationBlocked(notBlocked, { studioId: "s", to: usClient, sender: usTollFree })).toBe(false);
  });

  it("the shared Canadian number does not text a US client, and still texts a Canadian one", async () => {
    expect(await isSmsDestinationBlocked(notBlocked, { studioId: "s", to: usClient, sender: caShared })).toBe(true);
    expect(await isSmsDestinationBlocked(notBlocked, { studioId: "s", to: caClient, sender: caShared })).toBe(false);
  });
});
