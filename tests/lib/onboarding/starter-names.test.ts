import { describe, expect, it } from "vitest";
import { chosenName } from "@/lib/onboarding/starter-names";

describe("the names in the welcome window", () => {
  it.each(["alex.example", "alex.example's studio", "alex.example's new studio"])("a name made from the email address starts empty: %s", (name) => {
    expect(chosenName(name, "alex.example@example.test")).toBe("");
  });
  it.each(["Alex Example", "Alex Example's studio", "alex"])("a chosen name stays: %s", (name) => {
    expect(chosenName(name, "alex.example@example.test")).toBe(name);
  });
  it("without a name or an address nothing breaks", () => {
    expect([chosenName(null, "a@example.test"), chosenName("Example", null)]).toEqual(["", "Example"]);
  });
});
