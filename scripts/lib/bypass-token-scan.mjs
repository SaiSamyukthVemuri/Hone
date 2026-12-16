// Security: callers report file paths only, never the matched bypass value.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import names from "./bypass-token-names.json" with { type: "json" };

const caseless = (name) => name.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);

export const BYPASS_VALUE_RE = new RegExp(
  `(?:${[...names.params, ...names.envNames].map(caseless).join("|")})${names.separator}${names.value}`,
);

export function containsBypassValue(text) {
  return BYPASS_VALUE_RE.test(text);
}

const BINARY =
  /\.(png|jpe?g|webp|avif|gif|ico|bmp|tiff?|pdf|zip|gz|tgz|br|zst|7z|wasm|woff2?|ttf|otf|eot|mp[34]|m4[av]|mov|webm|mkv|avi|ogg|wav|flac|aac)$/i;
const SNIFF_BYTES = 8192;

export function trackedFilesWithBypassValue(cwd = process.cwd()) {
  const files = execFileSync("git", ["ls-files"], { cwd, encoding: "utf8" }).split("\n").filter(Boolean);
  return files.filter((f) => {
    if (BINARY.test(f)) return false;
    let bytes;
    try {
      bytes = readFileSync(`${cwd}/${f}`);
    } catch {
      return false;
    }
    if (bytes.subarray(0, SNIFF_BYTES).includes(0)) return false;
    return containsBypassValue(bytes.toString("utf8"));
  });
}
