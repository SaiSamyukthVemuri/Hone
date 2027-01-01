import { ESLint } from "eslint";
import { expect, it } from "vitest";

const eslint = new ESLint();

it.each([
  ["lib/email/templates/appointment.ts", "@/lib/booking/tz"],
  ["lib/sms/templates.ts", "../booking/tz"],
  ["lib/sms/templates/reminders.ts", "../../booking/tz"],
])("requires an unambiguous time in %s", async (filePath, from) => {
  const format = async (name: string) => {
    const [result] = await eslint.lintText(`import { ${name} as time } from "${from}"; export { time };`, { filePath });
    return result.messages.filter((m) => m.severity === 2).map((m) => m.ruleId);
  };
  expect(await format("localTimeString")).toEqual(["no-restricted-imports"]);
  expect(await format("localTimeString12h")).toEqual([]);
}, 30_000);

it("still permits 24-hour calculations outside message templates", async () => {
  const [result] = await eslint.lintText('export { localTimeString } from "@/lib/booking/tz";', {
    filePath: "lib/sms/reminder-quiet-hours.ts",
  });
  expect(result.errorCount).toBe(0);
}, 30_000);

it.each(["lib/booking/slots.ts", "app/(app)/clients/[id]/sessions/[sessionId]/EditSessionStartedAt.tsx", "app/(app)/calendar/QuickBookDrawer.tsx"])(
  "keeps device-local time out of studio scheduling in %s",
  async (filePath) => {
    const [local] = await eslint.lintText("export const hour = (d: Date) => d.getHours();", { filePath });
    expect(local.messages.map((m) => m.ruleId)).toContain("no-restricted-properties");
    const [utc] = await eslint.lintText("export const hour = (d: Date) => d.getUTCHours();", { filePath });
    expect(utc.errorCount).toBe(0);
  },
  30_000,
);
