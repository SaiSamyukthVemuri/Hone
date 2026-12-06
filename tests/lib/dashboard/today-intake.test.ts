import { describe, expect, it } from "vitest";
import { join } from "node:path";
import {
  practitionerIntakeReviewHref,
  resolveTodayIntakeAction,
  selectCurrentIntakeByClient,
  type TodayIntakeRow,
} from "@/lib/dashboard/today-intake";
function executableOnly(source: string): string {
  return (
    source
      // JSX comment BLOCKS first. A line filter cannot see them: only the
      // opening line begins with `{/*`, and every line after it begins with
      // ordinary prose, so the body of a `{/* … */}` comment reached the
      // assertions below as if it were code. That made this guard trip on a
      // dashboard comment that merely used the word "acknowledgement" while
      // explaining a navigation. Prose must not be able to trip a source
      // assertion any more than it may satisfy one.
      .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
      .split("\n")
      .filter((l) => {
        const t = l.trim();
        return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
      })
      .join("\n")
  );
}
function functionSource(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  if (start === -1) return "";
  const after = source.slice(start);
  const end = after.search(/\n(?:\/\/ -{10,}|(?:export )?(?:async )?function )/);
  return end === -1 ? after : after.slice(0, end);
}
describe("resolveTodayIntakeAction — state matrix", () => {
  it("submitted intake: Review intake, to the practitioner review route", () => {
    expect(
      resolveTodayIntakeAction({ status: "submitted", clientId: "c1" }),
    ).toEqual({ label: "Review intake", href: "/clients/c1/intake" });
  });
  it("reviewed intake: Review intake, to the SAME route", () => {
    expect(
      resolveTodayIntakeAction({ status: "reviewed", clientId: "c1" }),
    ).toEqual({ label: "Review intake", href: "/clients/c1/intake" });
    expect(
      resolveTodayIntakeAction({ status: "reviewed", clientId: "c1" })?.href,
    ).toBe(
      resolveTodayIntakeAction({ status: "submitted", clientId: "c1" })?.href,
    );
  });
  it("in_progress intake: NOT labelled Review intake — no action at all", () => {
    expect(
      resolveTodayIntakeAction({ status: "in_progress", clientId: "c1" }),
    ).toBeNull();
  });
  it("no intake on file: no review action is fabricated", () => {
    expect(resolveTodayIntakeAction({ status: null, clientId: "c1" })).toBeNull();
  });
  it("only submitted/reviewed ever produce an action", () => {
    const producing = (["in_progress", "submitted", "reviewed", null] as const)
      .filter((s) => resolveTodayIntakeAction({ status: s, clientId: "c1" }))
      .map((s) => s);
    expect(producing).toEqual(["submitted", "reviewed"]);
  });
});
describe("navigation contract", () => {
  it("the href is the canonical practitioner review route", () => {
    expect(practitionerIntakeReviewHref("abc")).toBe("/clients/abc/intake");
  });
  it("no state can produce the public /intake/<token> route", () => {
    for (const status of ["in_progress", "submitted", "reviewed", null] as const) {
      const href =
        resolveTodayIntakeAction({ status, clientId: "c1" })?.href ?? "";
      expect(href.startsWith("/intake/")).toBe(false);
      expect(href).not.toMatch(/token/i);
    }
  });
  it("every produced href is an app-internal /clients/<id>/intake path", () => {
    for (const status of ["submitted", "reviewed"] as const) {
      const href = resolveTodayIntakeAction({ status, clientId: "c-1" })!.href;
      expect(href).toMatch(/^\/clients\/[^/]+\/intake$/);
    }
  });
});
describe("selectCurrentIntakeByClient", () => {
  const OLD_REVIEWED: TodayIntakeRow = {
    client_id: "c1",
    status: "reviewed",
    created_at: "2026-01-01T00:00:00.000Z",
  };
  const NEW_IN_PROGRESS: TodayIntakeRow = {
    client_id: "c1",
    status: "in_progress",
    created_at: "2026-08-01T00:00:00.000Z",
  };
  it("older reviewed + newer in_progress: the NEWER row is current", () => {
    expect(
      selectCurrentIntakeByClient([NEW_IN_PROGRESS, OLD_REVIEWED]).get("c1"),
    ).toBe("in_progress");
    expect(
      selectCurrentIntakeByClient([OLD_REVIEWED, NEW_IN_PROGRESS]).get("c1"),
    ).toBe("in_progress");
  });
  it("...and therefore Today offers NO review action for that client", () => {
    const status =
      selectCurrentIntakeByClient([NEW_IN_PROGRESS, OLD_REVIEWED]).get("c1") ??
      null;
    expect(resolveTodayIntakeAction({ status, clientId: "c1" })).toBeNull();
  });
  it("older in_progress + newer submitted: the newer row is current", () => {
    const rows: TodayIntakeRow[] = [
      { client_id: "c1", status: "submitted", created_at: "2026-08-01T00:00:00.000Z" },
      { client_id: "c1", status: "in_progress", created_at: "2026-01-01T00:00:00.000Z" },
    ];
    expect(selectCurrentIntakeByClient(rows).get("c1")).toBe("submitted");
    expect(
      resolveTodayIntakeAction({ status: "submitted", clientId: "c1" }),
    ).not.toBeNull();
  });
  it("keeps clients independent and never invents one", () => {
    const map = selectCurrentIntakeByClient([
      NEW_IN_PROGRESS,
      OLD_REVIEWED,
      { client_id: "c2", status: "reviewed", created_at: "2026-02-02T00:00:00.000Z" },
    ]);
    expect(map.get("c1")).toBe("in_progress");
    expect(map.get("c2")).toBe("reviewed");
    expect(map.get("c3")).toBeUndefined();
    expect(map.size).toBe(2);
  });
  it("no rows: an empty map, so every client resolves to no action", () => {
    expect(selectCurrentIntakeByClient([]).size).toBe(0);
  });
  it("does not mutate its input", () => {
    const rows: TodayIntakeRow[] = [NEW_IN_PROGRESS, OLD_REVIEWED];
    const before = JSON.stringify(rows);
    selectCurrentIntakeByClient(rows);
    expect(JSON.stringify(rows)).toBe(before);
  });
});
