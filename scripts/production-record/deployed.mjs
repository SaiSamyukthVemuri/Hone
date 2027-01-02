import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classify } from "../classify-changes.mjs";

// Constraint: the one deployed decision. The canonical guard and the record refresh both import it.
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const NON_SHIPPING_ROOTS = [
  [/^tests\//, "unit, DB and migration tests: run in CI, absent from the bundle"],
  [/^e2e[a-z-]*\//, "Playwright specs and their fixtures: run against a build, never part of one"],
  [/^\.github\//, "workflows and templates: they decide what CI does, not what production serves"],
  [/^scripts\//, "operator and CI tooling, except those the production build runs"],
  [/^playwright(\.[\w.-]+)?\.config\./, "test-runner configuration"],
  [/^vitest(\.[\w.-]+)?\.config\./, "test-runner configuration"],
  [/^eslint\.config\./, "linter configuration: gates the build, never served by it"],
  [/^hk\.pkl$/, "local Git hook configuration"],
];

export function productionBuildScripts(root = ROOT) {
  const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const build = pkg.scripts?.build ?? "";
  return [...build.matchAll(/\bscripts\/[\w./-]+\.(?:mjs|cjs|js|ts)\b/g)].map((m) => m[0]);
}

export const PRODUCTION_BUILD_SCRIPTS = productionBuildScripts();

export function nonShippingReason(file) {
  if (PRODUCTION_BUILD_SCRIPTS.includes(file)) return null;
  for (const [re, why] of NON_SHIPPING_ROOTS) if (re.test(file)) return why;
  return null;
}

export function isDeployed(file) {
  return nonShippingReason(file) === null && !classify([file]).docs_only;
}

export function mergeChanges(files) {
  return {
    runtime: files.some(isDeployed),
    migrations: files.filter((f) => f.startsWith("supabase/migrations/")).sort(),
  };
}
