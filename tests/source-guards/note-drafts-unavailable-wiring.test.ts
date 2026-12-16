import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// A failed draft read must reach BOTH editors as "unavailable" and withhold the draft actions from them, so no autosave
// begins on a key whose stored draft could not be read. The final Save is independent of the draft actions and stays allowed.
const page = readFileSync(join(process.cwd(), "app/(app)/clients/[id]/page.tsx"), "utf8");

describe("the client page treats a failed draft read as unavailable, not as no drafts", () => {
  it("derives the unavailable flag from the loader's typed result", () => {
    expect(page).toMatch(/const draftsUnavailable = noteDraftLoad\.status === "unavailable"/);
    expect(page).toMatch(/const noteDrafts = noteDraftLoad\.status === "ok" \? noteDraftLoad\.drafts : \[\]/);
  });
  it("the notes section and the budget card get the flag; they and the Skin & hair section get no draftActions while it is set", () => {
    expect(page.match(/draftsUnavailable=\{draftsUnavailable\}/g)?.length).toBe(2);
    expect(page.match(/noteDraftsEnabledFor\(studio\.id\) && !draftsUnavailable \?/g)?.length).toBe(3);
    const skin = page.slice(page.indexOf('data-testid="notes-skin-hair"'), page.indexOf("lead={{ skin_hair_analysis"));
    expect(skin).toMatch(/draftActions=\{noteDraftsEnabledFor\(studio\.id\) && !draftsUnavailable \? /);
  });
});

describe("a budget draft is passed to the unavailable card too", () => {
  it("ClientBudgetCardUnavailable receives the budget draft", () => {
    expect(page).toMatch(/<ClientBudgetCardUnavailable draft=\{noteDrafts\.find\(\(d\) => d\.key\.kind === "budget"\) \?\? null\} \/>/);
  });
});
