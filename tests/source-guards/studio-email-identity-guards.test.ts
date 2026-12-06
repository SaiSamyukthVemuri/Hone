import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SENDER_ADDRESS } from "@/lib/email/studio-identity";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

const IDENTITY = read("lib/email/studio-identity.ts");
const TRANSPORT = read("lib/email/send-appointment.ts");
const CLIENT = read("lib/email/client.ts");
const DOC10 = read("docs/10_DEPLOYMENT_AND_ENV.md");

describe("one place builds the From header", () => {
  it("nobody HAND-ASSEMBLES a From header", () => {
    const modules = [
      "lib/email/send-welcome.ts",
      "lib/email/new-client-waitlist-send.ts",
      "lib/email/send-appointment.ts",
      "lib/ops/alert-email.ts",
    ];
    const offenders = modules
      .map((f) => [f, read(f)] as const)
      .filter(([, src]) => /via Hone\s*</.test(src) || /from:\s*`/.test(src));
    expect(offenders.map(([f]) => f)).toEqual([]);
  });

  it("the transport calls the builder rather than interpolating a name", () => {
    expect(TRANSPORT).toMatch(/from: opts\.studioIdentity\s*\?\s*buildFromHeader\(/);
    expect(TRANSPORT).not.toMatch(/from:\s*`/);
  });

  it("there is still exactly ONE transport, not two", () => {
    expect(CLIENT).toMatch(/export const FROM_ADDRESS/);
    expect(CLIENT).toContain(`"Hone <${SENDER_ADDRESS}>"`);
  });
});

describe("Reply-To is attached only when resolved", () => {
  it("the transport guards the header on a truthy resolved value", () => {
    expect(TRANSPORT).toMatch(/if \(opts\.studioIdentity\?\.replyTo\) \{\s*\n\s*payload\.replyTo = opts\.studioIdentity\.replyTo;/);
  });

  it("no caller passes a client address as the reply address", () => {
    expect(IDENTITY).not.toMatch(/clientEmail/);
    expect(TRANSPORT).not.toMatch(/replyTo:\s*(params|p|opts)\.client/);
  });
});

describe("the sanitiser removes rather than escapes", () => {
  it("strips control characters and RFC specials", () => {
    expect(IDENTITY).toMatch(/sanitizeStudioDisplayName/);
    expect(IDENTITY).toMatch(/\.replace\(/);
    expect(IDENTITY).not.toMatch(/encodeURI|escapeHtml|JSON\.stringify\(raw/);
  });

  it("the display name is length-capped", () => {
    expect(IDENTITY).toMatch(/MAX_DISPLAY_NAME_LENGTH/);
    expect(IDENTITY).toMatch(/\.slice\(0, MAX_DISPLAY_NAME_LENGTH\)/);
  });
});

describe("Hone-facing mail is deliberately NOT studio-branded", () => {
  it("ops alerts still send as Hone", () => {
    const OPS = read("lib/ops/alert-email.ts");
    expect(OPS).not.toMatch(/studioIdentity|buildFromHeader/);
  });

  it("team invitations still send as Hone", () => {
    const TEAM = read("app/(app)/settings/team/actions.ts");
    expect(TEAM).not.toMatch(/studioIdentity|buildFromHeader/);
  });
});

describe("docs and source describe the same thing", () => {
  it("docs no longer claim a studio-branded From for ALL mail without qualification", () => {
    const line = DOC10.split("\n").find((l) => l.includes("Transactional email provider"))!;
    expect(line).toContain(SENDER_ADDRESS);
    expect(line).not.toMatch(/^- Transactional email provider\. The from-address pattern is/);
  });

  it("docs state the Reply-To authority and its omit-on-absent rule", () => {
    expect(DOC10).toMatch(/postcare_contact_email/);
    expect(DOC10).toMatch(/owner_email/);
    expect(DOC10).toMatch(/omitted/);
    expect(DOC10).toMatch(/never the client's own address/);
  });

  it("docs record that Hone learns only that Resend ACCEPTED a message", () => {
    expect(DOC10).toMatch(/no delivery webhook|no bounce or complaint tracking/i);
  });
});
