import tsParser from "<repo>/node_modules/@typescript-eslint/parser/dist/index.js";
import tsPlugin from "<repo>/node_modules/@typescript-eslint/eslint-plugin/dist/index.js";
const strict = tsPlugin.configs["strict-type-checked"].rules;
const rules = {};
for (const k of Object.keys(strict)) if (k.startsWith("@typescript-eslint/")) rules[k] = "warn";
Object.assign(rules, {
  "@typescript-eslint/switch-exhaustiveness-check": ["warn", { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: false }],
  "@typescript-eslint/consistent-type-assertions": ["warn", { assertionStyle: "as", objectLiteralTypeAssertions: "never" }],
  "@typescript-eslint/strict-boolean-expressions": "warn",
  "@typescript-eslint/prefer-nullish-coalescing": "warn",
  "@typescript-eslint/no-unnecessary-type-conversion": "warn",
  "@typescript-eslint/explicit-module-boundary-types": "warn",
  "complexity": ["warn", 15],
  "max-depth": ["warn", 4],
  "max-lines": ["warn", { max: 400, skipBlankLines: true, skipComments: true }],
  "max-lines-per-function": ["warn", { max: 80, skipBlankLines: true, skipComments: true }],
  "max-params": ["warn", 4],
  "no-nested-ternary": "warn",
});
export default [
  { ignores: ["**/node_modules/**", ".next/**"] },
  { files: ["**/*.{ts,tsx}"],
    languageOptions: { parser: tsParser, parserOptions: { projectService: true, tsconfigRootDir: "<repo>/" } },
    plugins: { "@typescript-eslint": tsPlugin },
    linterOptions: { reportUnusedDisableDirectives: "off" },
    rules },
];
