import tsParser from "<repo>/node_modules/@typescript-eslint/parser/dist/index.js";
import tsPlugin from "<repo>/node_modules/@typescript-eslint/eslint-plugin/dist/index.js";
const sev = (v) => Array.isArray(v) ? ["warn", ...v.slice(1)] : "warn";
const rules = {};
for (const [k, v] of Object.entries(tsPlugin.configs["strict-type-checked"].rules)) if (k.startsWith("@typescript-eslint/")) rules[k] = sev(v);
Object.assign(rules, {
  "@typescript-eslint/switch-exhaustiveness-check": ["warn", { considerDefaultExhaustiveForUnions: false }],
  "@typescript-eslint/consistent-type-assertions": ["warn", { assertionStyle: "as", objectLiteralTypeAssertions: "never" }],
  "@typescript-eslint/no-unsafe-type-assertion": "warn",
  "@typescript-eslint/strict-boolean-expressions": "warn",
  "@typescript-eslint/prefer-nullish-coalescing": "warn",
  "@typescript-eslint/explicit-module-boundary-types": "warn",
});
export default [{ files: ["**/*.ts"],
  languageOptions: { parser: tsParser, parserOptions: { project: ["<scratch>/tsconfig.sample.json"], tsconfigRootDir: "<repo>/" } },
  plugins: { "@typescript-eslint": tsPlugin },
  linterOptions: { reportUnusedDisableDirectives: "off" }, rules }];
