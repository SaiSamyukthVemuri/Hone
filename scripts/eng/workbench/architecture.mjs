import { fileURLToPath } from "node:url";
import config from "./dependency-cruiser.cjs";
import { sourceFiles } from "./rules/source.mjs";
import { runTool } from "./rules/run-tool.mjs";

const rules = new Map(config.forbidden.map(rule => [rule.name, rule.comment]));

export function architecture(paths) {
  const files = sourceFiles(paths);
  const targets = paths.length && files.length <= 100 ? files : ["app", "components", "lib"];
  const configFile = fileURLToPath(new URL("./dependency-cruiser.cjs", import.meta.url));
  const { data } = runTool("depcruise", ["--config", configFile, "-T", "json", ...targets]);
  return reportArchitecture(files, data);
}

export function reportArchitecture(files, data) {
  const modules = new Map(data.modules.map(module => [module.source, module]));
  for (const path of files) {
    const item = modules.get(path);
    if (!item || item.couldNotResolve || !Array.isArray(item.dependencies)) {
      throw new Error("dependency-cruiser missed " + path);
    }
    if (item.dependencies.some(dep => dep.couldNotResolve && /^(?:@\/|\.)/.test(dep.module))) {
      throw new Error("Unresolved local import in " + path);
    }
  }

  const selected = new Set(files);
  const findings = [];
  for (const { from, to, rule } of data.summary.violations) {
    if (!rules.has(rule.name) || !modules.has(from) || typeof to !== "string") {
      throw new Error("Unexpected dependency-cruiser violation");
    }
    if (selected.has(from)) {
      findings.push({ path: from, rule: rule.name, message: rules.get(rule.name) + " Target " + to });
    }
  }
  return { tool: "dependency-cruiser", scanned: files.length, findings };
}
