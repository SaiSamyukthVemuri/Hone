import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const root = path.resolve(__dirname, "../../..");
const read = (rel: string) => readFileSync(path.join(root, rel), "utf8");
const BOOK = read("app/(app)/clients/[id]/BookAppointment.tsx");
const ACTIONS = read("app/(app)/calendar/actions.ts");
describe("client-page override reuses the shared action + is owner-only in the UI", () => {
  it("uses the SAME server action as the calendar (no second implementation)", () => {
    expect(BOOK).toMatch(/import \{ bookAppointmentForClientAction \} from "\.\.\/\.\.\/calendar\/actions"/);
    expect(BOOK).toMatch(/allow_outside_availability/);
  });
  it("the override UI + payload is gated on isOwner (non-owners never see it)", () => {
    expect(BOOK).toMatch(/isOwner/);
    expect(BOOK).toMatch(/isOwner &&/);
    expect(BOOK).toMatch(/overrideActive/);
  });
  it("sends the typed studio date and time, never an instant worked out in the browser", () => {
    expect(BOOK).toMatch(/fd\.set\("local_date", date\);\s*fd\.set\("local_time", overrideTime\);/);
    expect(BOOK).not.toMatch(/utcInstantFromLocal/);
  });
});
describe("server gate is the simple binding policy (owner-only bypass, no client trust)", () => {
  it("gates purely on the flag + server-resolved owner role (no duration/source scoping)", () => {
    expect(ACTIONS).toMatch(
      /if \(allowOutsideAvailability && practitioner\.role !== "owner"\)/,
    );
    expect(ACTIONS).toMatch(/Only the studio owner can book outside/);
    expect(ACTIONS).not.toMatch(/durationOverride == null &&\s*\n?\s*practitioner\.role !== "owner"/);
  });
  it("keeps the pre-existing scheduling guards intact (past-time, studio scope, overlap constraint)", () => {
    expect(ACTIONS).toMatch(/in the past/i);
    expect(ACTIONS).toMatch(/\.from\("services"\)[\s\S]{0,200}\.eq\("studio_id", studio\.id\)/);
    expect(ACTIONS).toMatch(/\.from\("clients"\)[\s\S]{0,200}\.eq\("studio_id", studio\.id\)/);
    expect(ACTIONS).toMatch(/23P01|exclusion/i);
  });
});
describe("public booking cannot pass the override", () => {
  it("the public booking action does not read allow_outside_availability", () => {
    const publicAction = read("app/book/[slug]/actions.ts");
    expect(publicAction).not.toMatch(/allow_outside_availability/);
  });
});
