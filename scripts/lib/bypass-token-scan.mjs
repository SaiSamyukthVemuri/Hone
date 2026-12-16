// Security: callers report file paths only, never the matched bypass value.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const VALUE = "[A-Za-z0-9_-]{16,}";
export const BYPASS_VALUE_RE = new RegExp(
  `x-vercel-protection-bypass(?:=|"?\\s*:\\s*"?)${VALUE}` +
    `|VERCEL_(?:BYPASS_TOKEN|AUTOMATION_BYPASS_SECRET)\\s*[=:]\\s*["']?${VALUE}`,
  "i",
);

export function containsBypassValue(text) {
  return BYPASS_VALUE_RE.test(text);
}

const BINARY = /\.(png|jpe?g|webp|gif|ico|pdf|zip|woff2?|ttf)$/i;

export function trackedFilesWithBypassValue(cwd = process.cwd()) {
  const files = execFileSync("git", ["ls-files"], { cwd, encoding: "utf8" }).split("\n").filter(Boolean);
  return files.filter((f) => {
    if (BINARY.test(f)) return false;
    try {
      return containsBypassValue(readFileSync(`${cwd}/${f}`, "utf8"));
    } catch {
      return false;
    }
  });
}
