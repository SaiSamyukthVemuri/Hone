import { expect, test } from "@playwright/test";

// Made-up values. The ones named private must never reach the summary.
test("passes", () => {
  expect(1).toBe(1);
});

test("shows the wrong status", async () => {
  await test.step("an optional check", async () => {
    expect("handled earlier").toBe("something else");
  }).catch(() => {});
  await test.step("cancel the visit", async () => {
    expect("Booked").toBe("Cancelled");
  });
});

test("compares a private body", () => {
  expect({ note: "private note text" }).toEqual({ note: "other private text" });
});
