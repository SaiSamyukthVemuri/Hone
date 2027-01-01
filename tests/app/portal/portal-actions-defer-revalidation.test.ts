import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.resolve(__dirname, "../../..", rel), "utf8");

function callRanges(src: string, callee: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const re = new RegExp(`\\b${callee}\\(`, "g");
  for (let m = re.exec(src); m; m = re.exec(src)) {
    let depth = 0;
    for (let i = m.index + callee.length; i < src.length; i += 1) {
      if (src[i] === "(") depth += 1;
      else if (src[i] === ")" && --depth === 0) { ranges.push([m.index, i]); break; }
    }
  }
  return ranges;
}

function revalidationsOutsideAfter(src: string): number {
  const deferred = callRanges(src, "after");
  return callRanges(src, "revalidatePath").filter(([start]) => !deferred.some(([a, b]) => start > a && start < b)).length;
}

function functionBody(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  const next = src.indexOf("\nexport ", start + 1);
  return src.slice(start, next === -1 ? undefined : next);
}

const ACTIONS: Array<[string, string, string]> = [
  ["profile save", "app/portal/profile-actions.ts", "saveProfile"],
  ["profile photo", "app/portal/profile-photo-actions.ts", "changeProfilePhoto"],
  ["message reply", "app/portal/portal-message-actions.ts", "createPortalMessageReplyAction"],
  ["rebooking", "app/portal/rebook-actions.ts", "bookAnotherAppointmentAction"],
];

describe("portal actions behind a pending button never put a page re-render in their response", () => {
  it.each(ACTIONS)("%s revalidates only after the response", (_label, file, fn) => {
    const body = functionBody(read(file), fn);
    expect(callRanges(body, "revalidatePath").length).toBeGreaterThan(0);
    expect(revalidationsOutsideAfter(body)).toBe(0);
  });

  it("the guard itself sees a bare revalidation", () => {
    expect(revalidationsOutsideAfter('revalidatePath("/portal");')).toBe(1);
    expect(revalidationsOutsideAfter('after(() => { revalidatePath("/portal"); });')).toBe(0);
  });
});

describe("the rebooking card refreshes the page only when the action allows it", () => {
  const CARD = read("app/portal/PortalRebookCard.tsx");
  it("asks for a page refresh only on a booking whose confirmation survives one", () => {
    expect(CARD).toMatch(/if \(res\.refreshPage\) requestPageRefresh\(\)/);
  });
});
