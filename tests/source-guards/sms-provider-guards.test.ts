import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const PROVIDER_DIR = "lib/sms/provider";
const TWILIO_ADAPTER = `${PROVIDER_DIR}/twilio-provider.ts`;
const FAKE_ADAPTER = `${PROVIDER_DIR}/fake-provider.ts`;
const PROVIDER_TYPES = `${PROVIDER_DIR}/types.ts`;
const PROVIDER_INDEX = `${PROVIDER_DIR}/index.ts`;
const ORCHESTRATION = "lib/sms/provisioning.ts";
const STORE = "lib/sms/provisioning-store.ts";

function code(rel: string): string {
  return read(rel)
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
}

describe("the provisioning boundary is server-only", () => {
  it.each([TWILIO_ADAPTER, FAKE_ADAPTER, PROVIDER_TYPES, PROVIDER_INDEX, ORCHESTRATION, STORE])(
    "%s imports server-only",
    (file) => {
      expect(code(file)).toContain('import "server-only"');
    },
  );

  it("no client component imports the provisioning boundary", () => {
    for (const file of [TWILIO_ADAPTER, PROVIDER_INDEX, ORCHESTRATION, STORE]) {
      expect(read(file)).not.toContain('"use client"');
    }
  });
});

describe("LOG_SECRET_NEGATIVE_CONTROL", () => {
  it("the adapter emits no logs at all", () => {
    const src = code(TWILIO_ADAPTER);
    expect(src).not.toMatch(/console\.(log|error|warn|info|debug)/);
  });

  it.each([FAKE_ADAPTER, PROVIDER_TYPES, PROVIDER_INDEX, ORCHESTRATION, STORE])(
    "%s emits no logs either",
    (file) => {
      expect(code(file)).not.toMatch(/console\.(log|error|warn|info|debug)/);
    },
  );

  it("the Auth Token is read in exactly one place and never interpolated into a message", () => {
    const src = code(TWILIO_ADAPTER);
    const reads = src.match(/TWILIO_AUTH_TOKEN/g) ?? [];
    expect(reads).toHaveLength(1);
    expect(src).toMatch(/Basic \$\{Buffer\.from\(/);
  });

  it("no module in the boundary stringifies a provider response", () => {
    for (const file of [TWILIO_ADAPTER, ORCHESTRATION, STORE]) {
      const src = code(file);
      expect(src).not.toMatch(/JSON\.stringify\s*\(\s*(res|response|json|data|body)\b/);
    }
  });

  it("the store never surfaces a Postgres error object", () => {
    const src = code(STORE);
    expect(src).not.toMatch(/String\(\s*error\s*\)/);
    expect(src).not.toMatch(/error\.message/);
  });

  it("the persisted error vocabulary cannot express a phone number or a token", () => {
    const src = read(PROVIDER_TYPES);
    const block = src.slice(
      src.indexOf("export const PROVIDER_ERROR_CODES"),
      src.indexOf("] as const;", src.indexOf("export const PROVIDER_ERROR_CODES")),
    );
    const codes = [...block.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(5);
    for (const c of codes) {
      expect(c).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
      expect(c).not.toMatch(/\d{4,}/);
    }
  });
});

describe("provider calls live in exactly one place", () => {
  it("the Twilio npm SDK is not a dependency", () => {
    const pkg = JSON.parse(read("package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {})).not.toContain("twilio");
    expect(Object.keys(pkg.devDependencies ?? {})).not.toContain("twilio");
  });

  it("nothing outside an allowlisted adapter names a Twilio host", () => {
    const allowed = new Set([
      TWILIO_ADAPTER,
      "lib/sms/twilio.ts",
      "lib/waitlist/mobile-verification/twilio-verify-provider.ts",
    ]);
    const hosts = /https:\/\/(api|messaging|lookups|verify)\.twilio\.com/;

    const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(path.join(ROOT, dir))) {
        if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue;
        const rel = `${dir}/${entry}`;
        const abs = path.join(ROOT, rel);
        if (statSync(abs).isDirectory()) {
          walk(rel);
          continue;
        }
        if (!/\.tsx?$/.test(entry)) continue;
        if (allowed.has(rel)) continue;
        if (hosts.test(readFileSync(abs, "utf8"))) offenders.push(rel);
      }
    };
    for (const top of ["app", "components", "lib"]) walk(top);
    expect(offenders).toEqual([]);
  });

  it("the orchestration performs no HTTP of its own", () => {
    const src = code(ORCHESTRATION);
    expect(src).not.toMatch(/\bfetch\s*\(/);
    expect(src).not.toContain("twilio.com");
    expect(src).not.toContain("TWILIO_");
  });

  it("every adapter request is bounded by a timeout", () => {
    const src = code(TWILIO_ADAPTER);
    expect(src).toContain("AbortController");
    expect(src).toMatch(/TIMEOUT_MS/);
    expect((src.match(/new AbortController\(\)/g) ?? [])).toHaveLength(1);
    expect((src.match(/await fetch\(/g) ?? [])).toHaveLength(1);
  });
});

describe("provider responses are parsed fail-closed", () => {
  it("SID shapes are validated before anything is trusted", () => {
    const src = code(PROVIDER_TYPES);
    expect(src).toMatch(/\^PN\[0-9a-fA-F\]\{32\}\$/);
    expect(src).toMatch(/\^MG\[0-9a-fA-F\]\{32\}\$/);
    expect(src).toMatch(/\^\\\+\[1-9\]\[0-9\]\{7,14\}\$/);
  });

  it("the adapter never reads a SID straight off a response", () => {
    const src = code(TWILIO_ADAPTER);
    const rawSidReads = src.match(/\.sid\b/g) ?? [];
    const validated = src.match(/as(PhoneNumberSid|MessagingServiceSid|String)\(/g) ?? [];
    expect(validated.length).toBeGreaterThanOrEqual(rawSidReads.length);
  });

  it("Contains is sent as digits, not as E.164", () => {
    const src = code(TWILIO_ADAPTER);
    expect(src).toMatch(/params\.set\("Contains", input\.phoneNumber\.replace\(\/\\D\/g, ""\)\)/);
  });

  it("pagination ends only on an EXPLICIT null cursor", () => {
    const src = code(TWILIO_ADAPTER);
    expect(src).toContain('!("next_page_url" in meta)');
    expect(src).toMatch(/if \(rawNext === null\)/);
  });

  it("a 400 is classified by the provider's own error code", () => {
    const src = code(TWILIO_ADAPTER);
    expect(src).toContain("NUMBER_UNAVAILABLE_CODES");
    expect(src).toMatch(/unavailable \? "number_no_longer_available" : "provider_rejected"/);
  });

  it("every claim-scoped provider operation is fenced BY CONSTRUCTION", () => {
    const src = code(ORCHESTRATION);
    expect(src).toMatch(/const provider = fenceProviderMutations\(/);
    expect(src).not.toMatch(/await stillOurs\(\)/);
  });

  it("a displaced worker's provider error never outranks lease_lost", () => {
    const src = code(ORCHESTRATION);
    expect(src).toMatch(/const wrote = /);
    expect(src).toMatch(/const displaced = \(\): ProvisionOutcome/);
  });

  it("an unparseable response is a failure, not a partial success", () => {
    const src = code(TWILIO_ADAPTER);
    expect(src).toContain("provider_response_unparseable");
  });
});

describe("browser-supplied provider identifiers are never authority", () => {
  it("the orchestration input carries no SID and no claim key", () => {
    const src = read(ORCHESTRATION);
    const block = src.slice(
      src.indexOf("export type ProvisionInput = {"),
      src.indexOf("};", src.indexOf("export type ProvisionInput = {")),
    );
    expect(block).not.toMatch(/phoneNumberSid\s*[?]?:/);
    expect(block).not.toMatch(/messagingServiceSid\s*[?]?:/);
    expect(block).not.toMatch(/claimKey\s*[?]?:/);
    expect(block).toMatch(/phoneNumber:\s*string/);
  });

  it("the claim key is minted by the database, never by the application", () => {
    const migration = readFileSync(
      path.join(ROOT, "supabase/migrations/0191_studio_sms_sender_provisioning.sql"),
      "utf8",
    );
    expect(migration).toMatch(/'hone-sms-' \|\| replace\(gen_random_uuid\(\)::text, '-', ''\)/);
    expect(code(ORCHESTRATION)).not.toMatch(/hone-sms-/);
    expect(code(STORE)).not.toMatch(/hone-sms-/);
  });

  it("the browser's grant excludes every provider identifier", () => {
    const migration = readFileSync(
      path.join(ROOT, "supabase/migrations/0191_studio_sms_sender_provisioning.sql"),
      "utf8",
    );
    const grant = migration.slice(
      migration.indexOf("grant select ("),
      migration.indexOf(") on public.studio_sms_senders to authenticated;"),
    );
    expect(grant).not.toContain("phone_number_sid");
    expect(grant).not.toContain("messaging_service_sid");
    expect(grant).not.toContain("provisioning_claim_key");
  });
});

describe("live provisioning is opt-in", () => {
  it("credentials alone do not arm the real adapter", () => {
    const src = code(PROVIDER_INDEX);
    expect(src).toContain("HONE_SMS_PROVISIONING_LIVE");
    expect(src).toMatch(/=== "true"/);
    expect(src).toMatch(/liveProvisioningArmed\(\)\s*\?\s*twilioProvisioningProvider\s*:\s*fake/);
  });

  it("the flag is not set anywhere in the repository", () => {
    const files = [".env.example", ".github/workflows/ci.yml", "package.json"];
    for (const rel of files) {
      let contents = "";
      try {
        contents = read(rel);
      } catch {
        continue;
      }
      expect(contents).not.toContain("HONE_SMS_PROVISIONING_LIVE");
    }
  });
});
