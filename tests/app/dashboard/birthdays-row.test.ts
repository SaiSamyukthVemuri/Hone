import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { BirthdaysRow } = await import("@/app/(app)/dashboard/birthdays-row");
const { AttentionCount } = await import("@/app/(app)/dashboard/secondary-stack");

const person = (id: string, day: number) => ({ id, name: `Client ${id}`, month: 12, day });
const row = (birthdays: ReturnType<typeof person>[] | null) =>
  renderToStaticMarkup(createElement(BirthdaysRow, { birthdays, today: "2026-12-24", accentColor: "blue" }));

describe("birthdays under the greeting", () => {
  it("nobody this month: no row at all", () => {
    expect(row([])).toBe("");
  });
  it("shows everybody in one row, today first, each a link to the client, in the studio's colour", () => {
    const html = row([person("a", 2), person("b", 9), person("c", 24), person("d", 26), person("e", 27), person("f", 28)]);
    expect([...html.matchAll(/href="\/clients\/(\w)\?tab=personal"/g)].map((m) => m[1])).toEqual(["c", "a", "b", "d", "e", "f"]);
    expect(html.match(/>Today</g)).toHaveLength(1);
    expect(html).toContain("Dec 24");
    expect(html).toContain("border-sky-200");
    expect(html).toContain("overflow-x-auto");
    expect(html).not.toContain("<details");
  });
  it("a read that failed is said, never shown as nobody", () => {
    expect(row(null)).toContain("Could not be loaded just now");
  });
});

describe("what the collapsed Needs attention still says", () => {
  const count = async (value: Promise<{ clients: number; items: number } | null>) => {
    const el = await AttentionCount({ count: value });
    return el ? renderToStaticMarkup(el).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : null;
  };
  it("the number waiting, nothing for none, and a question mark when it is not known", async () => {
    expect(await count(Promise.resolve({ clients: 3, items: 5 }))).toBe("5 5 items waiting");
    expect(await count(Promise.resolve({ clients: 0, items: 1 }))).toBe("1 1 item waiting");
    expect(await count(Promise.resolve({ clients: 0, items: 0 }))).toBeNull();
    expect(await count(Promise.resolve(null))).toBe("? Could not be counted just now");
    expect(await count(Promise.reject(new Error("down")))).toBe("? Could not be counted just now");
  });
});
