import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const page = readFileSync("app/(app)/calendar/[id]/page.tsx", "utf8");
const sessionPage = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
const section = readFileSync("components/appointment/postcare-section.tsx", "utf8");
const actions = readFileSync("app/(app)/calendar/actions.ts", "utf8");
const autoSend = readFileSync("app/(app)/calendar/postcare-auto-send.ts", "utf8");
const send = readFileSync("lib/email/send-appointment.ts", "utf8");
const template = readFileSync("lib/email/templates/postcare.ts", "utf8");
const code = (s: string) => s.split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n");
describe("postcare carries no client name, so a preview and a send cannot differ by name", () => {
  it("the postcare template takes no client name", () => {
    expect(code(template)).not.toMatch(/clientName/);
  });
  it("neither page hands the preview a client name, and the preview takes none", () => {
    expect(code(page)).not.toMatch(/<PostcareSection[^>]*?clientName=/);
    expect(code(page)).not.toMatch(/storedClientName/);
    expect(code(sessionPage)).not.toMatch(/<PostcareSection[^>]*?clientName=/);
    expect(code(section)).not.toMatch(/clientName/);
  });
  it("the manual send, the automatic send and the sender pass no client name", () => {
    const sender = code(send).slice(code(send).indexOf("export async function sendPostcareToClient"));
    expect(sender.slice(0, sender.indexOf("\n}\n"))).not.toMatch(/clientName/);
    const manual = code(actions).slice(code(actions).indexOf("sendPostcareToClient({"));
    expect(manual.slice(0, manual.indexOf("});"))).not.toMatch(/clientName/);
    const auto = code(autoSend).slice(code(autoSend).indexOf("send({"));
    expect(auto.slice(0, auto.indexOf("})"))).not.toMatch(/clientName/);
  });
  it("the move dialog and the briefing card, which are screen labels, keep the display name", () => {
    expect(code(page)).toMatch(/clientName: data\.client\?\.name \?\? null/);
    expect(code(page)).toMatch(/data\.client = \{ \.\.\.rest, name: clientDisplayName\(/);
  });
});
