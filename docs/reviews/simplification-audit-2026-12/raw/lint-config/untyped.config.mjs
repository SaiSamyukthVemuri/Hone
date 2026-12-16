import tsParser from "<repo>/node_modules/@typescript-eslint/parser/dist/index.js";
import tsPlugin from "<repo>/node_modules/@typescript-eslint/eslint-plugin/dist/index.js";
export default [{ files: ["**/*.{ts,tsx}"],
  languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
  plugins: { "@typescript-eslint": tsPlugin },
  linterOptions: { reportUnusedDisableDirectives: "off" },
  rules: {
    "@typescript-eslint/no-explicit-any": "warn",
    "@typescript-eslint/no-non-null-assertion": "warn",
    "@typescript-eslint/consistent-type-assertions": ["warn", { assertionStyle: "as", objectLiteralTypeAssertions: "never" }],
    "@typescript-eslint/ban-ts-comment": "warn",
    "complexity": ["warn", 15],
    "max-depth": ["warn", 4],
    "max-lines": ["warn", { max: 400, skipBlankLines: true, skipComments: true }],
    "max-lines-per-function": ["warn", { max: 80, skipBlankLines: true, skipComments: true }],
    "max-params": ["warn", 4],
    "no-nested-ternary": "warn",
  } }];
