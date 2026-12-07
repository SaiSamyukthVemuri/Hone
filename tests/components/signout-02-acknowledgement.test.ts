import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// SIGNOUT-02 — the acknowledgement contract, pinned where a browser cannot see.
//
// The BEHAVIOURAL proof is e2e/signout-acknowledgement.spec.ts: a real held
// Server Action, a real second press at a disabled control, real computed
// colours under both motion preferences. This file pins the things that proof
// is structurally bad at — WHICH mechanism was used, and the absences that
// matter (no timer, no onClick, no claimed success), which a passing browser
// run can never demonstrate.
//
// The SIGNOUT-01 form-mount pins live in tests/app/mobile-ux.test.ts and are
// unchanged in substance: they now follow the control into this leaf rather
// than asserting over markup that moved.

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

// LINE comments before BLOCK comments: a `//` line containing `/*` otherwise
// leaves the block stripper eating to the next `*/`, removing real code and
// making every "does not contain" assertion vacuously true. This file leans
// heavily on absence assertions, so that ordering is load-bearing here.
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
    // Every absence assertion below is vacuous if the stripper over-eats. The
    // leaf's header discusses `onClick`, `setTimeout` and `PendingButton` BY
    // NAME, so this is not a formality: without it, the "no timer" and "no
    // click handler" pins would pass on a file that had all three.
    expect(leaf, "real code survives").toContain("useFormStatus");
    expect(leaf, "real code survives").toContain('type="submit"');
    // These tokens exist ONLY inside comments in that file.
    expect(leaf, "comment prose is gone").not.toContain("SIGNOUT-01");
    expect(leaf, "comment prose is gone").not.toContain("PendingButton");
  });
});

describe("SIGNOUT-02 · the mechanism is the shipped one", () => {

  it("is a client leaf, and does not weaken the server-safe primitive boundary", () => {
    // `useFormStatus` reports nothing unless it runs inside the form it reads,
    // so this MUST be a leaf — and a client one. components/ui/ is the
    // server-compatible set with its own guard; this deliberately does not
    // live there.
    expect(read(LEAF)).toContain('"use client"');
    expect(() => read("components/ui/SignOutMenuItem.tsx")).toThrow();
  });

});

describe("SIGNOUT-02 · SIGNOUT-01 is not weakened", () => {

  it("logout authority stays server-side and unchanged", () => {
    // This slice is presentation only. If it ever needs to touch the action,
    // that is a different change with a different risk tier.
    const actions = read("app/(app)/dashboard/actions.ts");
    expect(actions).toMatch(/await supabase\.auth\.signOut\(\)/);
    expect(actions).toMatch(/redirect\("\/login"\)/);

    // AND THE REDIRECT IS UNCONDITIONAL, which is what makes a SECOND logout
    // harmless rather than harmless by accident.
    //
    // The hold is owned by the shell that can observe the settlement, so a
    // shell that returns mid-logout — reachable only through browser history —
    // starts clear and its Sign out works again. That is the deliberate half
    // of the trade: the alternative, a hold that survives into a shell with no
    // observer, disables every menu destination for the life of the document
    // AND leaves "Signing out…" showing with nothing able to retract it.
    //
    // It is only a safe trade while a duplicate lands the practitioner on
    // /login anyway. `signOut()` does not branch on the Supabase result, so a
    // logout with no session still redirects. Making that conditional would
    // turn a returned shell's second press into an error boundary.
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
    // The rule this pins: the pending state must expire because the ACTION
    // answered, never because time passed. A timer would report a resolution
    // that had not happened.
    expect(leaf).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
    expect(leaf).not.toMatch(/progress|percent|\bstep\b/i);
  });

});

describe("SIGNOUT-02b · the pending state outlives the panel", () => {
  const shells = [ACCOUNT, MENU];

  it("the observer cannot be unmounted by a dismissal, and never writes on unmount", () => {
    // `useFormStatus` reports only for the form it runs inside, so the
    // observer has to be IN the form — and the form is on the shell's
    // persistent root, which closing the panel or crossing the breakpoint
    // cannot take down.
    const reporter = codeOnly(read("app/(app)/SignOutFlightReporter.tsx"));
    expect(reporter).toContain("useFormStatus");
    // IT RELEASES; IT DOES NOT ACQUIRE. The visible control sits OUTSIDE this
    // hidden form, so its own `useFormStatus()` never fires — it is disabled
    // only by `busy` from the shared store. Acquiring here, in a passive
    // effect, left the control enabled between the press and the effect. The
    // form's `onSubmit` takes the hold synchronously instead.
    expect(reporter).toContain("setSignOutInFlight(false);");
    expect(reporter).not.toContain("setSignOutInFlight(true)");
    // Only a reporter that actually saw the submission may release it, or a
    // mount-time `false` would decrement a hold this form never placed.
    expect(reporter).toContain("if (!sawPending.current) return;");
    // THE HOLD IS TAKEN IN THE SUBMIT EVENT, synchronously, and a DUPLICATE
    // submission is cancelled there too. React does not render inside a single
    // task, so three presses delivered in one task all find the control
    // enabled however early the hold is taken — measured: three logouts on the
    // wire. `preventDefault` only ever fires for a submission this form
    // instance has already made, so the first one, and the no-JS path where
    // this handler never runs at all, are untouched.
    for (const f of shells) {
      const code = codeOnly(read(f));
      expect(code, f).toContain("onSubmit={(event) => {");
      expect(code, f).toContain("if (submitted.current) {");
      expect(code, f).toContain("event.preventDefault();");
      expect(code, f).toContain("submitted.current = true;");
      expect(code, f).toContain("setSignOutInFlight(true);");
      // Per-instance, so a stranded hold cannot cancel a later logout.
      expect(code, f).toContain("const submitted = useRef(false);");
    }
    // It observes; it does not submit, and it renders nothing.
    expect(reporter).toContain("return null;");
    expect(reporter).not.toMatch(/<form[\s>]/);
    // AND IT NEVER RELEASES ON UNMOUNT. A component going away is not
    // evidence that the request ended; releasing there previously let a
    // second logout be submitted while the first was still running. Nor does
    // it need to: the hold belongs to the shell this reporter lives in (see
    // the per-mount pin below), so it cannot outlast this observer.
    expect(reporter).not.toMatch(/return \(\) =>/);

    const store = codeOnly(read("app/(app)/signout-flight.tsx"));
    expect(store).toContain("useSyncExternalStore");
    expect(store).toContain("function getServerSnapshot(): boolean {");
    // Counted and floored, so overlapping publishers cannot release each other.
    expect(store).toContain("if (inFlight < 0) inFlight = 0;");
    // No inference levers, and no client wrapper.
    expect(store).not.toContain("orphan");
    expect(store).not.toContain("adopt");
    expect(store).not.toContain("setTimeout");
    expect(store).not.toContain("trackSignOut");

    // AND THE HOLD IS PER-MOUNT, NOT MODULE STATE — the one thing the
    // reporter's lifetime genuinely does bound. Only a reporter inside a
    // mounted form can observe a settlement, so a hold held at module scope
    // OUTLIVED every component able to release it: unmount the `(app)` group
    // mid-logout, return in the same document, and the fresh shell read a hold
    // nothing left alive could clear — menus disabled for the document's life.
    // Pinned as the absence of module-scoped mutable state; the arithmetic and
    // the isolation are proved in signout-flight-store.test.ts.
    expect(store).toContain("export function createSignOutFlight()");
    expect(store).toContain("const store = useRef<SignOutFlight | null>(null);");
    expect(
      store,
      "the hold is module state again, so it can outlive the only observer that could release it",
    ).not.toMatch(/^let /m);

    // ONE provider ABOVE BOTH MENUS, or the two shells would hold separate
    // flags — which is the breakpoint defect this slice opened on.
    const layout = codeOnly(read("app/(app)/layout.tsx"));
    const opened = layout.indexOf("<SignOutFlightProvider>");
    const closed = layout.indexOf("</SignOutFlightProvider>");
    expect(opened, "the shell has no sign-out hold provider").toBeGreaterThan(-1);
    // Step 0 of the HON-40 shell contract moved both menus into HeaderCluster, which the layout renders once,
    // inside this provider. The menus' provider membership is therefore the cluster's.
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
    // The layout itself stays a SERVER component; the provider is the only
    // client boundary this adds.
    expect(read("app/(app)/layout.tsx")).not.toContain('"use client"');
  });

  it("no click handler crept onto the submit path", () => {
    // The SIGNOUT-01 defect, re-checked because this change edits both shells.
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
    // Repeating the hover colour is invisible to a mouse user, because
    // pressing necessarily hovers first. The browser proof compares the two
    // computed colours; this keeps them from being spelled the same.
    const hover = leaf.match(/hover:bg-(\S+?)[\s"]/)?.[1];
    const active = leaf.match(/active:bg-(\S+?)[\s"]/)?.[1];
    expect(hover, "the idle row still has a hover fill").toBeTruthy();
    expect(active, "the row has a press fill").toBeTruthy();
    expect(active).not.toBe(hover);
  });
});
