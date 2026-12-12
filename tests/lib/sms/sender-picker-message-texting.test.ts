import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { pickerMessage } from "@/lib/sms/sender-picker-copy";

describe("the picker's success message says what sends today: shared versus none", () => {
  for (const result of ["provisioned", "already_active"]) {
    it(`${result}, shared: texts keep leaving from Hone's shared number until approval`, () => {
      const m = pickerMessage({ ok: true, result }, "shared");
      expect(m).toMatch(/Hone's shared number/);
      expect(m).not.toMatch(/no texts are sent|sends none|sends no texts/i);
    });
    it(`${result}, none: no texts are sent until approval`, () => {
      const m = pickerMessage({ ok: true, result }, "none");
      expect(m).toMatch(/no texts are sent/i);
      expect(m).not.toMatch(/shared number/);
    });
    it(`${result}, paused: says Hone paused the studio's texts, not that approval restarts them`, () => {
      const m = pickerMessage({ ok: true, result }, "paused");
      expect(m).toMatch(/Hone has paused this studio's texts/);
      expect(m).not.toMatch(/start once the carrier approves|shared number/);
    });
  }
  it("the setup actions read the lookup's answer after a successful setup and pass it to the message", () => {
    const src = readFileSync("app/(app)/settings/integrations/text-messaging/actions.ts", "utf8");
    expect(src.match(/pickerMessage\(out, await textingNow\(out, ctx\.actor\.studioId\)\)/g)).toHaveLength(2);
    expect(src).toMatch(/readOwnSenderReading\(createAdminClient\(\), studioId, null\)/);
  });
});
