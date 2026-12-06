/* eslint-disable @typescript-eslint/no-explicit-any -- recorded child environments are untyped JSON */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface FakeGhKit {
  root: string;
  make(name: string, answer: string): string;
  records(): any[];
  clear(): void;
  cleanup(): void;
}

export function fakeGhKit(): FakeGhKit {
  const root = mkdtempSync(path.join(os.tmpdir(), "verify-05a-gh-"));
  const rec = path.join(root, "record.jsonl");
  return {
    root,
    make(name, answer) {
      const dir = path.join(root, name);
      mkdirSync(dir, { recursive: true });
      const src = [
        `#!${process.execPath}`,
        `const fs = require("fs");`,
        `let home = null; try { home = fs.readdirSync(process.env.HOME); } catch (e) { home = "unreadable: " + e.code; }`,
        `fs.appendFileSync(${JSON.stringify(rec)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env, home }) + "\\n");`,
        answer,
      ].join("\n");
      writeFileSync(path.join(dir, "gh"), src);
      chmodSync(path.join(dir, "gh"), 0o755);
      return dir;
    },
    records: () => (existsSync(rec) ? readFileSync(rec, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []),
    clear: () => rmSync(rec, { force: true }),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

export const DEDICATED = `ghp_${"V".repeat(36)}`;
export const OPERATOR = `gho_${"O".repeat(36)}`;
export const REST_REQ = {
  label: "candidate-runs",
  rest: "repos/SaiSamyukthVemuri/Hone/actions/workflows/289443461/runs?head_sha=958b9d536e055e746499262cdc1a740e13501bf2&event=pull_request&per_page=100",
};

export function withProcessEnv<T>(vars: Record<string, string>, f: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  try {
    return f();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export function primitiveRows(kit: FakeGhKit, jsonDir: string) {
  return {
    "PT-no-dedicated-token": (createPrimitive: any): string | null => {
      for (const env of [
        { GH_TOKEN: OPERATOR, PATH: `${jsonDir}:/usr/bin:/bin` },
        { PATH: `${jsonDir}:/usr/bin:/bin` },
      ]) {
        kit.clear();
        const r: any = withProcessEnv({ GH_TOKEN: OPERATOR }, () => {
          const p = createPrimitive({ env, timeoutMs: 3000 });
          try {
            return p.ok ? p.request(REST_REQ) : p;
          } finally {
            p.close?.();
          }
        });
        if (r?.ok !== false || r?.reason !== "read_failed") return `no dedicated token: ${JSON.stringify(r).slice(0, 120)}`;
        if (kit.records().length) return "gh was invoked without the dedicated token";
      }
      return null;
    },
    "PT-child-env-from-nothing": (createPrimitive: any): string | null => {
      kit.clear();
      const out: any = withProcessEnv({ GITHUB_TOKEN: OPERATOR, VERIFY_CANARY_PROCESS: "process-canary" }, () => {
        const p = createPrimitive({ env: { HONE_ENG_READ_TOKEN: DEDICATED, PATH: `${jsonDir}:/usr/bin:/bin`, VERIFY_CANARY_PARAM: "param-canary", GH_TOKEN: OPERATOR }, timeoutMs: 3000 });
        try {
          return p.ok ? p.request(REST_REQ) : p;
        } finally {
          p.close?.();
        }
      });
      if (!out?.ok) return `request failed: ${JSON.stringify(out).slice(0, 120)}`;
      const rec = kit.records();
      if (rec.length !== 1) return `expected one gh invocation, saw ${rec.length}`;
      const env = rec[0].env;
      for (const k of ["GITHUB_TOKEN", "VERIFY_CANARY_PROCESS", "VERIFY_CANARY_PARAM"]) if (k in env) return `${k} inherited`;
      if (env.GH_TOKEN !== DEDICATED) return "GH_TOKEN is not the dedicated token";
      if (env.HOME !== env.GH_CONFIG_DIR || !Array.isArray(rec[0].home) || rec[0].home.length) return "HOME is not a fresh empty GH_CONFIG_DIR";
      return null;
    },
  };
}
