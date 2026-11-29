import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

// HON-124 item 20 / Codex P2s on #1838. A <form action> in a CLIENT component must keep a SERVER action attached directly, so before hydration or without JS
// the browser's own post still reaches it. A client function in that slot (an inline `async (formData) => …`, or a handler declared in the same file) is
// not a server-action reference and would do nothing there. With JS, an onSubmit handler prevents that post, runs the action itself and reads its ActionResult.
// Scope: every "use client" file under app/ and components/ (server components may define inline "use server" actions, which ARE server actions).
const ROOT = path.resolve(__dirname, "../..");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    const st = statSync(path.join(ROOT, rel));
    if (st.isDirectory()) out.push(...files(rel));
    else if (rel.endsWith(".tsx")) out.push(rel);
  }
  return out;
}

const INLINE = /<form\b(?:[^>]|=>)*?\baction=\{\s*(?:async\s*)?\(/g;
const NAMED = /<form\b(?:[^>]|=>)*?\baction=\{([A-Za-z_$][\w$]*)\}/g;
const DECLARED = (n: string) => new RegExp(`(?:const|let)\\s+${n}\\s*=\\s*(?:async\\s*)?(?:\\(|[A-Za-z_$][\\w$]*\\s*=>)|function\\s+${n}\\s*\\(`);

/** The offending form actions in one source file: inline client functions, and names declared as functions in the same file. */
export function clientFormActions(src: string): string[] {
  const s = strip(src);
  const bad: string[] = [];
  for (const m of s.matchAll(INLINE)) bad.push(`inline function at line ${s.slice(0, m.index).split("\n").length}`);
  for (const m of s.matchAll(NAMED)) if (DECLARED(m[1]).test(s)) bad.push(`${m[1]} is declared in this file, at line ${s.slice(0, m.index).split("\n").length}`);
  return bad;
}

// The one deliberate exception: the delete-session form is not rendered at all until JS runs (it opens from a type="button"), so there is no no-JS case.
const ALLOWED: Record<string, string> = {
  "app/(app)/clients/[id]/sessions/[sessionId]/DeleteSessionForm.tsx": "the form only exists after a JS click; a no-JS visitor never sees it",
};

describe("client <form action> keeps a server action attached", () => {
  const clientFiles = [...files("app"), ...files("components")].filter((f) => /^\s*["']use client["']/.test(readFileSync(path.join(ROOT, f), "utf8")));
  it("scans a real set of client files (positive control)", () => {
    expect(clientFiles.length).toBeGreaterThan(100);
  });
  it("no client component puts a client function in <form action>", () => {
    const found: Record<string, string[]> = {};
    for (const f of clientFiles) {
      if (ALLOWED[f]) continue;
      const bad = clientFormActions(readFileSync(path.join(ROOT, f), "utf8"));
      if (bad.length) found[f] = bad;
    }
    expect(found).toEqual({});
  });
  it("the allowed exception is still a client-function form, so the allowance is not stale", () => {
    for (const f of Object.keys(ALLOWED)) expect(clientFormActions(readFileSync(path.join(ROOT, f), "utf8")).length, f).toBeGreaterThan(0);
  });
  it("negative controls: the detector refuses an inline function and a same-file handler, and accepts an attached action", () => {
    expect(clientFormActions('<form action={async (formData) => { await go(formData); }}>')).toHaveLength(1);
    expect(clientFormActions('async function handle(fd: FormData) {}\n<form action={handle}>')).toHaveLength(1);
    expect(clientFormActions('<form action={action as unknown as (fd: FormData) => Promise<void>} onSubmit={go}>')).toHaveLength(0);
    expect(clientFormActions("<form action={saveAction}>")).toHaveLength(0);
  });
  it("the converted forms attach the action and read the result in a handler", () => {
    const read = (p: string) => strip(readFileSync(path.join(ROOT, p), "utf8"));
    expect(read("app/(app)/settings/services/ServiceOrderList.tsx")).toMatch(/action=\{saveAction as unknown as/);
    expect(read("app/(app)/settings/services/ServiceFormControls.tsx")).toMatch(/action=\{action as unknown as/);
    expect(read("app/(app)/clients/UnarchiveClientForm.tsx")).toMatch(/action=\{action as unknown as/);
    expect(read("app/(app)/clients/UnarchiveClientForm.tsx")).toContain("NEXT_REDIRECT");
    expect(read("app/(app)/settings/availability/AvailabilityClient.tsx")).toMatch(/action=\{action as unknown as/);
  });
});
