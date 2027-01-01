import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sourceFiles } from "./rules/source.mjs";
import { runTool } from "./rules/run-tool.mjs";

const config = fileURLToPath(new URL("doctor.json", import.meta.url));
const rules = new Set(Object.keys(JSON.parse(readFileSync(config, "utf8")).rules));

export function doctorFindings(report, paths) {
  if (report?.number_of_files !== paths.size || report?.number_of_rules !== rules.size ||
      !Array.isArray(report?.diagnostics)) {
    throw new Error("React Doctor did not run the selected rules on all requested files.");
  }
  return report.diagnostics.map(item => {
    const rule = /^react-doctor\(([\w-]+)\)$/.exec(item?.code)?.[1];
    const path = item?.filename?.replaceAll("\\", "/");
    const line = item?.labels?.[0]?.span?.line;
    if (!rules.has("react-doctor/" + rule) || !paths.has(path) || !Number.isSafeInteger(line) ||
        line < 1 || typeof item.message !== "string" || !item.message.trim()) {
      throw new Error("Unexpected React Doctor diagnostic.");
    }
    return { path, line, rule, message: item.message };
  });
}

export function doctor(paths = []) {
  const files = sourceFiles(paths);
  const findings = [];
  for (let start = 0; start < files.length; start += 150) {
    const batch = files.slice(start, start + 150);
    const { data } = runTool("oxlint", [
      "--threads=1", "--format=json", "--disable-nested-config", "--config", config, "--", ...batch,
    ], { REACT_DOCTOR_NO_TELEMETRY: "1", REACT_DOCTOR_NO_CACHE: "1" });
    findings.push(...doctorFindings(data, new Set(batch)));
  }
  findings.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.rule.localeCompare(b.rule));
  return { tool: "react-doctor", scanned: files.length, findings };
}
