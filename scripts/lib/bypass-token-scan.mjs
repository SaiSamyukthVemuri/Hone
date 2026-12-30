// Security: callers report file paths only, never the matched bypass value.
import { execFileSync } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import names from "../../lib/logging/bypass-token-names.json" with { type: "json" };

const caseless = (name) => name.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);

export const BYPASS_VALUE_RE = new RegExp(
  `(?:${[...names.params, ...names.envNames].map(caseless).join("|")})${names.separator}${names.value}`,
);

export function containsBypassValue(text) {
  return BYPASS_VALUE_RE.test(text);
}

const BINARY =
  /\.(png|jpe?g|webp|avif|gif|ico|bmp|tiff?|pdf|zip|gz|tgz|br|zst|7z|wasm|woff2?|ttf|otf|eot|mp[34]|m4[av]|mov|webm|mkv|avi|ogg|wav|flac|aac)$/i;

const SYMLINK = "120000";
const GITLINK = "160000";

function trackedText(cwd, mode, path) {
  return mode === SYMLINK ? readlinkSync(`${cwd}/${path}`) : readFileSync(`${cwd}/${path}`, "utf8");
}

export function scanTrackedFiles(cwd = process.cwd()) {
  const withValue = [];
  const unreadable = [];
  const records = execFileSync("git", ["ls-files", "-z", "-s"], { cwd, encoding: "utf8" }).split("\0").filter(Boolean);
  for (const record of records) {
    const tab = record.indexOf("\t");
    const mode = record.slice(0, 6);
    const path = record.slice(tab + 1);
    if (mode === GITLINK || BINARY.test(path)) continue;
    let text;
    try {
      text = trackedText(cwd, mode, path);
    } catch {
      unreadable.push(path);
      continue;
    }
    if (containsBypassValue(text)) withValue.push(path);
  }
  return { withValue, unreadable };
}
