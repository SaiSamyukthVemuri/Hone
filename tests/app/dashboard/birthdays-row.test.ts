import { createElement } from "react";
import { renderToStaticMarkup, renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { BirthdaysPlace, BirthdaysRow, LateBirthdays, birthdaysInTime } = await import("@/app/(app)/dashboard/birthdays-row");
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

describe("a slow birthday read never holds the day back", () => {
  const props = { today: "2026-12-24", accentColor: "blue" as const };
  it("comes with the page when it is ready, also when it failed", async () => {
    expect(await birthdaysInTime(Promise.resolve([person("a", 2)]))).toEqual([person("a", 2)]);
    expect(await birthdaysInTime(Promise.reject(new Error("down")))).toBeNull();
  });
  it("gives up waiting, keeps the place of the row, and fills it when the answer comes", async () => {
    const never = new Promise<never>(() => {});
    const deadline = new Promise((resolve) => setImmediate(() => resolve("blocked")));
    expect(await Promise.race([birthdaysInTime(never), deadline])).toBe("late");
    expect(renderToStaticMarkup(createElement(BirthdaysPlace, { ...props, birthdays: [], later: never }))).toBe("");
    const first = renderToString(createElement(BirthdaysPlace, { ...props, birthdays: "late", later: never }));
    expect(first).toContain('data-testid="dashboard-birthdays-pending"');
    expect(first).toContain("h-[46px]");
    const later = Promise.resolve([person("a", 2)]);
    expect(renderToStaticMarkup(await LateBirthdays({ ...props, later }))).toContain("Client a");
    expect(renderToStaticMarkup(await LateBirthdays({ ...props, later: Promise.reject(new Error("down")) }))).toContain("Could not be loaded just now");
  });
});

describe("what the collapsed Needs attention still says", () => {
  const count = async (value: Promise<{ clients: number; items: number } | null>, unfinished: Promise<number> = Promise.resolve(0)) => {
    const el = await AttentionCount({ count: value, unfinished: () => unfinished });
    return el ? renderToStaticMarkup(el).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : null;
  };
  it("the number waiting, nothing for none, and a question mark when it is not known", async () => {
    expect(await count(Promise.resolve({ clients: 3, items: 5 }))).toBe("5 5 items waiting");
    expect(await count(Promise.resolve({ clients: 0, items: 1 }))).toBe("1 1 item waiting");
    expect(await count(Promise.resolve({ clients: 0, items: 0 }))).toBeNull();
    expect(await count(Promise.resolve(null))).toBe("? Could not be counted just now");
    expect(await count(Promise.reject(new Error("down")))).toBe("? Could not be counted just now");
  });
  it("an old visit nobody finished still leaves a mark when nothing else waits", async () => {
    const none = Promise.resolve({ clients: 0, items: 0 });
    expect(await count(none, Promise.resolve(1))).toBe("1 1 visit not finished");
    expect(await count(none, Promise.resolve(40))).toBe("40 40 visits not finished");
    expect(await count(none, Promise.reject(new Error("down")))).toBe("? Could not be counted just now");
    expect(await count(Promise.resolve({ clients: 2, items: 2 }), Promise.resolve(40))).toBe("2 2 items waiting");
  });
});
