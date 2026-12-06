import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const STATUS_LIB = "lib/sms/sender-status.ts";
const CARD = "app/(app)/settings/integrations/SmsSenderStatusCard.tsx";
const PAGE = "app/(app)/settings/integrations/text-messaging/page.tsx";

const codeOnly = (source: string) =>
  source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");

const SURFACES = [
  { name: "sender-status lib", rel: STATUS_LIB },
  { name: "status card", rel: CARD },
] as const;

describe("the comment stripper itself", () => {
  it("keeps code and drops prose", () => {
    const raw = read(STATUS_LIB);
    const code = codeOnly(raw);
    expect(code).toContain("export function presentSenderStatus");
    expect(raw).toContain("It reads. That");
    expect(code).not.toContain("It reads. That");
  });
});

describe("no provider, no orchestration, no claim", () => {
  const FORBIDDEN = [
    "provisionStudioSmsSender",
    "adoptExistingStudioSmsSender",
    "searchAvailableSenderNumbers",
    "createProvisioningStore",
    "resolveProvisioningProvider",
    "liveProvisioningArmed",
    "twilioProvisioningProvider",
    "FakeSmsProvisioningProvider",
    "fenceProviderMutations",
    "sendProvisioningTest",
    "renewLease",
  ] as const;

  for (const { name, rel } of SURFACES) {
    const code = codeOnly(read(rel));
    for (const symbol of FORBIDDEN) {
      it(`${name} never references ${symbol}`, () => {
        expect(code).not.toContain(symbol);
      });
    }
  }
});

describe("no write reaches studio_sms_senders from this surface", () => {
  for (const { name, rel } of SURFACES) {
    const code = codeOnly(read(rel));

    it(`${name} performs no insert/update/upsert/delete`, () => {
      expect(code).not.toMatch(/\.insert\(/);
      expect(code).not.toMatch(/\.update\(/);
      expect(code).not.toMatch(/\.upsert\(/);
      expect(code).not.toMatch(/\.delete\(/);
    });

    it(`${name} calls no RPC`, () => {
      expect(code).not.toMatch(/\.rpc\(/);
    });
  }
});

describe("authority is the database's, not this module's", () => {
  const code = codeOnly(read(STATUS_LIB));

  it("never constructs a service-role client", () => {
    expect(code).not.toContain("createAdminClient");
    expect(code).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
    expect(code).not.toContain("service_role");
  });

  it("takes the caller's client as an argument rather than making one", () => {
    expect(code).toMatch(/client:\s*SupabaseClient/);
    expect(code).not.toContain('from "@/lib/supabase/server"');
  });

  it("the page passes the request-scoped session client", () => {
    const page = codeOnly(read(PAGE));
    expect(page).toContain("readOwnStudioSmsSender");
    expect(page).toMatch(/createClient\(\)/);
    expect(page).not.toContain("createAdminClient");
  });

  it("the page stays owner-only", () => {
    const page = codeOnly(read(PAGE));
    expect(page).toMatch(/practitioner\.role !== "owner"/);
    expect(page).toMatch(/<OwnerOnlyNotice>/);
    expect(page).not.toMatch(/redirect\(/);
  });
});

describe("the card is a server component with nothing to press", () => {
  const raw = read(CARD);
  const code = codeOnly(raw);

  it("declares no client boundary", () => {
    expect(raw).not.toMatch(/^"use client";/m);
  });

  it("renders no control that could start anything", () => {
    expect(code).not.toMatch(/<button/i);
    expect(code).not.toMatch(/<form/i);
    expect(code).not.toContain("onClick");
    expect(code).not.toContain("onSubmit");
    expect(code).not.toContain("useTransition");
    expect(code).not.toContain("action=");
  });

  it("communicates state as words, not colour alone", () => {
    expect(code).toContain("TONE_LABEL");
    expect(code).toContain("{view.headline}");
  });
});
