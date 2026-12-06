/* eslint-disable @typescript-eslint/no-explicit-any -- primitives are untyped objects from an .mjs module */

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const HOME_PREFIX = "hone-eng-gh-";

export function primitiveHomes() {
  let root = "";
  let saved: string | undefined;
  let maxSeen = 0;
  const live = new Set<any>();
  const count = () => (root ? readdirSync(root).filter((n) => n.startsWith(HOME_PREFIX)).length : 0);
  return {
    setup() {
      saved = process.env.TMPDIR;
      root = mkdtempSync(path.join(os.tmpdir(), "verify-05a-homes-"));
      process.env.TMPDIR = root;
    },
    wrap(create: (o: any) => any) {
      return (o: any) => {
        const p = create(o);
        if (p && typeof p.close === "function") live.add(p);
        maxSeen = Math.max(maxSeen, count());
        return p;
      };
    },
    closeAll() {
      for (const p of live) {
        try {
          p.close();
        } catch {
          /* a close that throws still leaves the guard to report the leak */
        }
      }
      live.clear();
    },
    leftovers: () => (root ? readdirSync(root).filter((n) => n.startsWith(HOME_PREFIX)) : []),
    maxSeen: () => maxSeen,
    root: () => root,
    teardown() {
      for (const p of live) {
        try {
          p.close();
        } catch {
          /* ignore */
        }
      }
      live.clear();
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
      if (root) rmSync(root, { recursive: true, force: true });
    },
  };
}
