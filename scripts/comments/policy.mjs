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

export function exemptionReason(value) {
  if (DIRECTIVES.some((re) => re.test(value))) return "directive";
  if (LICENSE.test(value)) return "license";
  return null;
}
