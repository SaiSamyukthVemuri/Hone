import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const codeOnly = (s: string) =>
  s
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
const LEAF = "app/(app)/SignOutMenuItem.tsx";
const ACCOUNT = "app/(app)/AccountMenu.tsx";
const MENU = "app/(app)/MobileMenu.tsx";
const leaf = codeOnly(read(LEAF));
describe("SIGNOUT-02 · the stripper is honest", () => {
  it("keeps code and drops prose", () => {
    expect(leaf, "real code survives").toContain("useFormStatus");
    expect(leaf, "real code survives").toContain('type="submit"');
    expect(leaf, "comment prose is gone").not.toContain("SIGNOUT-01");
    expect(leaf, "comment prose is gone").not.toContain("PendingButton");
  });
});
describe("SIGNOUT-02 · the mechanism is the shipped one", () => {
  it("is a client leaf, and does not weaken the server-safe primitive boundary", () => {
    expect(read(LEAF)).toContain('"use client"');
    expect(() => read("components/ui/SignOutMenuItem.tsx")).toThrow();
  });
});
describe("SIGNOUT-02 · SIGNOUT-01 is not weakened", () => {
  it("logout authority stays server-side and unchanged", () => {
    const actions = read("app/(app)/dashboard/actions.ts");
    expect(actions).toMatch(/await supabase\.auth\.signOut\(\)/);
    expect(actions).toMatch(/redirect\("\/login"\)/);
    expect(
      actions,
      "the /login redirect is nested — a duplicate logout can now fail instead of landing on /login",
    ).toMatch(/^  redirect\("\/login"\);$/m);
    expect(
      actions,
      "the sign-out action grew a branch; a logout with no session may no longer redirect",
    ).not.toMatch(/\bif\s*\(/);
  });
});
describe("SIGNOUT-02 · the state is truthful", () => {
  it("has no timer and no fake progress", () => {
    expect(leaf).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
    expect(leaf).not.toMatch(/progress|percent|\bstep\b/i);
  });
});
describe("SIGNOUT-02b · the pending state outlives the panel", () => {
  const shells = [ACCOUNT, MENU];
  it("the observer cannot be unmounted by a dismissal, and never writes on unmount", () => {
    const reporter = codeOnly(read("app/(app)/SignOutFlightReporter.tsx"));
    expect(reporter).toContain("useFormStatus");
    expect(reporter).toContain("setSignOutInFlight(false);");
    expect(reporter).not.toContain("setSignOutInFlight(true)");
    expect(reporter).toContain("if (!sawPending.current) return;");
    for (const f of shells) {
      const code = codeOnly(read(f));
      expect(code, f).toContain("onSubmit={(event) => {");
      expect(code, f).toContain("if (submitted.current) {");
      expect(code, f).toContain("event.preventDefault();");
      expect(code, f).toContain("submitted.current = true;");
      expect(code, f).toContain("setSignOutInFlight(true);");
      expect(code, f).toContain("const submitted = useRef(false);");
    }
    expect(reporter).toContain("return null;");
    expect(reporter).not.toMatch(/<form[\s>]/);
    expect(reporter).not.toMatch(/return \(\) =>/);
    const store = codeOnly(read("app/(app)/signout-flight.tsx"));
    expect(store).toContain("useSyncExternalStore");
    expect(store).toContain("function getServerSnapshot(): boolean {");
    expect(store).toContain("if (inFlight < 0) inFlight = 0;");
    expect(store).not.toContain("orphan");
    expect(store).not.toContain("adopt");
    expect(store).not.toContain("setTimeout");
    expect(store).not.toContain("trackSignOut");
    expect(store).toContain("export function createSignOutFlight()");
    expect(store).toContain("const store = useRef<SignOutFlight | null>(null);");
    expect(
      store,
      "the hold is module state again, so it can outlive the only observer that could release it",
    ).not.toMatch(/^let /m);
    const layout = codeOnly(read("app/(app)/layout.tsx"));
    const opened = layout.indexOf("<SignOutFlightProvider>");
    const closed = layout.indexOf("</SignOutFlightProvider>");
    expect(opened, "the shell has no sign-out hold provider").toBeGreaterThan(-1);
    const cluster = codeOnly(read("app/(app)/HeaderCluster.tsx"));
    for (const menu of ["<AccountMenu", "<MobileMenu"]) {
      expect(cluster.indexOf(menu), `${menu} is missing from the header cluster`).toBeGreaterThan(-1);
    }
    for (const menu of ["<HeaderCluster"]) {
      const at = layout.indexOf(menu);
      expect(at, `${menu} is missing from the shell layout`).toBeGreaterThan(-1);
      expect(
        at > opened && at < closed,
        `${menu} is outside the sign-out hold provider, so it holds a private flag`,
      ).toBe(true);
    }
    expect(read("app/(app)/layout.tsx")).not.toContain('"use client"');
  });
  it("no click handler crept onto the submit path", () => {
    expect(leaf).not.toMatch(/onClick/);
    for (const f of shells) {
      const code = codeOnly(read(f));
      const open = code.indexOf("<form action={signOut}>");
      const close = code.indexOf("</form>", open);
      expect(code.slice(open, close), f).not.toMatch(/onClick/);
    }
  });
});
describe("SIGNOUT-02 · the press survives reduced motion", () => {
  it("the press differs from the hover fill at source", () => {
    const hover = leaf.match(/hover:bg-(\S+?)[\s"]/)?.[1];
    const active = leaf.match(/active:bg-(\S+?)[\s"]/)?.[1];
    expect(hover, "the idle row still has a hover fill").toBeTruthy();
    expect(active, "the row has a press fill").toBeTruthy();
    expect(active).not.toBe(hover);
  });
});
