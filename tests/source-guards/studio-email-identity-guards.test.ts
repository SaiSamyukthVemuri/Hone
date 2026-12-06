import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SENDER_ADDRESS } from "@/lib/email/studio-identity";
const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");
const DOC10 = read("docs/10_DEPLOYMENT_AND_ENV.md");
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
