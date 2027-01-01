import { expect, it } from "vitest";
import { localBooksTarget } from "../../practice-finance-db/local-target";

const url = "postgres://postgres@127.0.0.1:55432/hone_books_test";

it("keeps local migration rehearsals in separate synthetic databases", () => {
  expect(localBooksTarget(undefined, "books")).toBeUndefined();
  expect(localBooksTarget(url, "books")).toBe(url + "_books");
  expect(localBooksTarget(url, "expenses")).toBe(url + "_expenses");
});

it.each([url.replace("127.0.0.1", "remote.invalid"), url.replace("55432", "54322"),
  url.replace("hone_books_test", "postgres"), url + "?host=remote.invalid",
  url + "#fragment", url.replace("postgres@", "other@")])("refuses other targets", raw => {
  expect(() => localBooksTarget(raw, "expenses")).toThrow("isolated Books");
});
