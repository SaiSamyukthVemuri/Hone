import { expect, test } from "vitest";
import { authorLabel } from "@/lib/attribution";
import { directoryPageDetails, parseDirectoryParams, queryDirectory } from "@/lib/clients/directory-query";
import { directoryMatchRank } from "@/lib/clients/directory-search";

const row = {
  id: "a", displayName: "Sam Lee", email: null, phone: null, archivedAt: null, pronouns: null,
};
const rank = (displayName: string) => directoryMatchRank({ ...row, displayName }, "sam");

test("an exact accented name outranks a longer prefix after normalization", () => {
  expect(rank("Sám")).toBeLessThan(rank("Samira"));
});

test("the best matching alias counts even when it comes last", () => {
  const client = { ...row, displayName: "Hasam", searchNames: ["Hasam", "Sam"] };
  expect(directoryMatchRank(client, "sam")).toBe(rank("Sam"));
});

test("a name match outranks an uppercase email match and both appear", () => {
  const page = queryDirectory(
    [
      { ...row, displayName: "Ada", searchNames: ["Ada"], email: "SAM@example.test" },
      { ...row, id: "b", displayName: "Hasam", searchNames: ["Hasam"] },
    ],
    { nextAppointments: new Map(), intake: new Map() },
    parseDirectoryParams({ q: "sam" }),
  );
  expect(page.rows.map(client => client.displayName)).toEqual(["Hasam", "Ada"]);
});

test("successful empty lookups give known empty states for appointments and intake", () => {
  const page = directoryPageDetails([row], { nextAppointments: new Map(), intake: new Map() });
  expect(page).toMatchObject({
    nextUnavailable: false, intakeUnavailable: false,
    rows: [{ next: { state: "none" }, intake: "not_submitted" }],
  });
});

test("intake status follows client identity when lookup order differs from display order", () => {
  const page = directoryPageDetails([row, { ...row, id: "b" }], {
    nextAppointments: new Map(),
    intake: new Map([["b", "reviewed"], ["a", "in_progress"]]),
  });
  expect(page.rows.map(client => [client.id, client.intake])).toEqual([["a", "not_submitted"], ["b", "reviewed"]]);
});

test("author labels trim names and identify blank or missing authors", () => {
  expect([null, "  ", " Ada "].map(authorLabel)).toEqual(["Unknown author", "Unknown author", "Ada"]);
});
