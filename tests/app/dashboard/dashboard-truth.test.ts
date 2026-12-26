import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  TODO_COMPACT_COUNT,
  TODO_DISCLOSURE_LIMIT,
} from "@/lib/dashboard/todo-model";
const ROOT = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const codeOnly = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
const LIST = read("app/(app)/dashboard/todo-list.tsx");
const LIST_CODE = codeOnly(LIST);
const SNAPSHOT = codeOnly(read("app/(app)/dashboard/practice-snapshot.tsx"));
describe("DASH-TRUTH-02 disclosure", () => {
  it("M1 there is a real, accessible toggle", () => {
    expect(LIST_CODE).toMatch(/<button/);
    expect(LIST_CODE).toMatch(/aria-expanded=\{expanded\}/);
    expect(LIST_CODE).toMatch(/aria-controls="dashboard-todo-list"/);
    expect(LIST_CODE).toMatch(/Show \$\{hiddenCount\} more/);
    expect(LIST_CODE).toMatch(/Show less/);
  });
  it("M2/M3 expansion slices the SAME ordered list, so order and links survive", () => {
    expect(LIST_CODE).toMatch(/expanded \? todo\.items : todo\.items\.slice\(0, TODO_COMPACT_COUNT\)/);
    expect(LIST_CODE).toMatch(/visible\.map\(\(item\)/);
    expect(LIST_CODE).toMatch(/href=\{item\.action\.href\}/);
  });
  it("M4 collapse is the same control, toggled", () => {
    expect(LIST_CODE).toMatch(/setExpanded\(\(v\) => !v\)/);
  });
  it("the count can only ever name rows that are actually loaded", () => {
    expect(LIST_CODE).toMatch(/todo\.items\.length - TODO_COMPACT_COUNT/);
    expect(TODO_COMPACT_COUNT).toBeLessThan(TODO_DISCLOSURE_LIMIT);
  });
  it("a genuine scan-cap truncation is still stated, but never as a control", () => {
    expect(LIST).toMatch(/Older items beyond this list are not included/);
    const tail = LIST.slice(LIST.indexOf("todo.moreCount > 0"));
    expect(tail).not.toMatch(/<button/);
  });
  it("no page navigation is introduced by the disclosure", () => {
    const tail = LIST_CODE.slice(LIST_CODE.indexOf("hiddenCount > 0"));
    expect(tail).not.toMatch(/<Link|router\.|href=/);
  });
});
describe("DASH-TRUTH-03 practice snapshot", () => {
  it("S1/S2 neither prepared label renders", () => {
    expect(SNAPSHOT).not.toMatch(/Payments prepared/);
    expect(SNAPSHOT).not.toMatch(/Test payments prepared/);
    expect(SNAPSHOT).not.toMatch(/testPayments\.prepared/);
  });
  it("S3/S4 the charged and refund counts moved to Financials", () => {
    expect(SNAPSHOT).not.toMatch(/Payments charged|Refunds|testPayments/);
  });
});
describe("previously shipped Dashboard fixes are preserved", () => {
  it("R1 the previous treatment opens inline", () => {
    const MEM = read("app/(app)/dashboard/dashboard-treatment-memory.tsx");
    expect(MEM).toMatch(/Last visit details/i);
    expect(codeOnly(MEM)).not.toMatch(/href=\{?["\`]\/calendar/);
  });
});
