import fs from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

const [modulePath, dir, name, hostile, at, mutant] = process.argv.slice(2);
const target = path.join(dir, name);
const seen = [];
let swapped = false;
const realLstat = fs.lstatSync;
const realUnlink = fs.unlinkSync;
for (const fn of ["openSync", "fstatSync", "readSync", "lstatSync", "statSync", "readFileSync", "readdirSync", "closeSync"]) {
  const orig = fs[fn];
  fs[fn] = function (...args) {
    seen.push(fn);
    const first = args[0];
    const aboutTarget = fn === "openSync" || fn === "lstatSync" || fn === "statSync" || fn === "readFileSync" ? String(first) === target : true;
    if (!swapped && fn === at && aboutTarget) {
      swapped = true;
      if (realLstat(hostile).isDirectory()) realUnlink(target);
      fs.renameSync(hostile, target);
    }
    return orig.apply(this, args);
  };
}
syncBuiltinESMExports();
const { receiptsApi } = await import("./receipt-mutants.mjs");
const api = await receiptsApi(modulePath, mutant);
const t0 = Date.now();
const r = api.readReceipts(dir);
process.stdout.write(
  JSON.stringify({ swapped, ms: Date.now() - t0, complete: r.complete, prs: (r.receipts ?? []).map((x) => x.pr), calls: [...new Set(seen)] }),
);
