export const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".sql"];

export const FROZEN_PREFIXES = ["supabase/migrations/", "supabase/rollbacks/"];

export const EXCLUDED_PATTERNS = [
  /^openwiki\//,
  /(^|\/)node_modules\//,
  /(^|\/)fixtures\//,
  /(^|\/)next-env\.d\.ts$/,
];

const DIRECTIVES = [
  /^\s*eslint(-disable|-enable|-env)?(\s|$)/,
  /^\s*eslint-disable-(next-)?line/,
  /^\s*global\s+\w/,
  /^\s*@ts-(expect-error|ignore|nocheck|check)\b/,
  /^\/\s*<(reference|amd-module)\b/,
  /^\s*prettier-ignore/,
  /^\s*(istanbul|c8|v8)\s+ignore/,
  /^\s*@vitest-environment\b/,
  /^\s*@jest-environment\b/,
  /^\s*@jsx(ImportSource|Runtime|Frag)?\b/,
  /^\s*@refresh\s+reset/,
  /^\s*biome-ignore/,
  /webpack[A-Z]\w*\s*:/,
  /^\s*@vite-ignore/,
  /^\s*#__(PURE|NO_SIDE_EFFECTS)__/,
  /^\s*@__(PURE|NO_SIDE_EFFECTS)__/,
];

const LICENSE = /SPDX-License-Identifier|copyright\s+(\(c\)|©)?\s*(19|20)\d\d|licensed under the/i;

export function isSourcePath(path) {
  return SOURCE_EXTENSIONS.some((ext) => path.endsWith(ext));
}

export function isExcludedPath(path) {
  return EXCLUDED_PATTERNS.some((re) => re.test(path));
}

export function isFrozenPath(path) {
  return FROZEN_PREFIXES.some((prefix) => path.startsWith(prefix));
}

const JSDOC_TYPE = /@(type|typedef|callback|template|satisfies|enum|overload|this|import)\b|@(param|arg|argument|returns?|property|prop|throws)\s*\{/;

const jsdocLines = (value) => value.split("\n").map((l) => l.replace(/^\s*\*+\s?/, ""));

export function exemptionReason(value) {
  const jsdoc = value.startsWith("*");
  const candidates = jsdoc ? jsdocLines(value) : [value];
  if (candidates.some((line) => DIRECTIVES.some((re) => re.test(line)))) return "directive";
  if (LICENSE.test(value) || (jsdoc && /@(license|preserve)\b/.test(value))) return "license";
  if (jsdoc && JSDOC_TYPE.test(value)) return "type";
  return null;
}
