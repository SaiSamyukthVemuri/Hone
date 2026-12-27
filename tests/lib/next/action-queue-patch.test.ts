import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { patchActionQueue, TARGET, withActionQueuePatch } from "@/lib/next/action-queue-patch.cjs";

const require = createRequire(import.meta.url);
const CJS = "node_modules/next/dist/client/components/app-router-instance.js";
const ESM = "node_modules/next/dist/esm/client/components/app-router-instance.js";
const types = require("next/dist/client/components/router-reducer/router-reducer-types.js") as Record<string, string>;
const read = (file: string) => readFileSync(file, "utf8");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

type Queue = { pending: unknown; dispatch: (payload: { type: string; name: string }, setState: (next: unknown) => void) => void };

function harness(source: string) {
  const running = new Map<string, { finish: () => void; fail: () => void }>();
  const started: string[] = [];
  const reducer = (state: object, payload: { name?: string; type: string }) =>
    new Promise((resolve, reject) => {
      const name = payload.name ?? payload.type;
      started.push(name);
      running.set(name, { finish: () => resolve(state), fail: () => reject(new Error("offline")) });
    });
  const stubs: Record<string, unknown> = {
    "./router-reducer/router-reducer-types": types,
    "./router-reducer/router-reducer": { reducer },
    react: { startTransition: (run: () => void) => run() },
    "../../shared/lib/is-thenable": require("next/dist/shared/lib/is-thenable.js"),
  };
  const mod = { exports: {} as { createMutableActionQueue: (state: object, hooks: null) => Queue } };
  runInNewContext(source, { module: mod, exports: mod.exports, require: (id: string) => stubs[id] ?? {}, window: { location: { origin: "http://hone.test" } }, process: { env: {} }, Promise, Object, Error });
  const queue = mod.exports.createMutableActionQueue({}, null);
  const go = async (type: string, name: string) => {
    queue.dispatch({ type, name }, (next) => { if (next instanceof Promise) next.catch(() => {}); });
    await tick();
  };
  return {
    queue, started,
    press: (name: string) => go(types.ACTION_SERVER_ACTION, name),
    follow: (name: string) => go(types.ACTION_NAVIGATE, name),
    settle: async (name: string, how: "finish" | "fail" = "finish") => { running.get(name)![how](); await tick(); await tick(); },
  };
}

async function pressDuringNavigation(source: string) {
  const h = harness(source);
  await h.press("first save");
  await h.follow("link");
  await h.press("second save");
  await h.settle("first save");
  await h.settle("link");
  return h;
}

describe("a button pressed while a page change is loading", () => {
  it("is lost by the Next.js version in use, which is why the patch exists", async () => {
    const h = await pressDuringNavigation(read(CJS));
    expect(h.started).not.toContain("second save");
  });

  it("runs once the page change finishes, in order, and the queue empties", async () => {
    const h = await pressDuringNavigation(patchActionQueue(read(CJS)));
    expect(h.started).toEqual(["first save", "link", "second save"]);
    await h.settle("second save");
    await h.settle(types.ACTION_REFRESH);
    expect(h.queue.pending).toBeNull();
    await h.press("later save");
    expect(h.started.at(-1)).toBe("later save");
  });

  it("runs every press in order when several are waiting", async () => {
    const h = harness(patchActionQueue(read(CJS)));
    await h.press("first save");
    await h.press("queued before");
    await h.follow("link");
    await h.press("pressed during");
    await h.settle("link");
    await h.settle("queued before");
    expect(h.started).toEqual(["first save", "link", "queued before", "pressed during"]);
  });

  it("does not run twice, or early, when the first save fails after the link was followed", async () => {
    const h = harness(patchActionQueue(read(CJS)));
    await h.press("first save");
    await h.follow("link");
    await h.press("second save");
    await h.settle("first save", "fail");
    expect(h.started, "nothing starts until the page change is done").toEqual(["first save", "link"]);
    await h.settle("link");
    expect(h.started.filter((name) => name === "second save")).toHaveLength(1);
  });
});

describe("the build applies it", () => {
  it("changes both copies Next ships, and refuses a copy it does not recognise", () => {
    for (const file of [CJS, ESM]) {
      const patched = patchActionQueue(read(file));
      expect(patched).toContain("if (actionQueue.last === actionQueue.pending) actionQueue.last = newAction;");
      expect(patched).toContain("if (!action.discarded) runRemainingActions(actionQueue, setState);");
      expect(TARGET.test(`/app/${file}`)).toBe(true);
      expect(() => patchActionQueue(patched), "applied once only").toThrow(/Next\.js changed/);
    }
    expect(() => patchActionQueue("export {}")).toThrow(/Next\.js changed/);
  });

  it("adds the rule to the browser build only, and next.config uses it", () => {
    const rules = (isServer: boolean) => withActionQueuePatch({ module: { rules: [] as unknown[] } }, { isServer }).module.rules;
    expect(rules(false)).toEqual([expect.objectContaining({ test: TARGET, enforce: "pre" })]);
    expect(rules(true)).toEqual([]);
    expect(read("next.config.ts")).toContain("webpack: withActionQueuePatch,");
  });
});
