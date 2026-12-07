import { RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, it } from "vitest";
import { noComments } from "../../scripts/eslint/no-comments.mjs";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
});

tester.run("no-comments", noComments, {
  valid: [
    { code: "// eslint-disable-next-line no-console\nconsole.log(1);" },
    { code: "// @ts-expect-error untyped\nconst a: number = '1';" },
    { code: "/// <reference types=\"node\" />\nexport {};" },
    { code: "// Security: the studio id comes from the session, never from a form.\nconst a = 1;" },
    { code: "// Constraint: a free visit is never charged.\nconst a = 1;" },
    { code: "/** @deprecated use next() */\nexport function prev() {}" },
    { code: "/** @type {import('next').NextConfig} */\nexport default {};", filename: "next.config.mjs" },
    { code: "const url = 'https://example.com'; // eslint-disable-line no-unused-vars" },
    { code: "const el = <div>{/* eslint-disable-next-line */}</div>;", filename: "a.tsx" },
  ],
  invalid: [
    { code: "// Explains what the next line does.\nconst a = 1;", errors: [{ messageId: "prose" }] },
    { code: "/* A block of history. */\nconst a = 1;", errors: [{ messageId: "prose" }] },
    { code: "const a = 1; // trailing note", errors: [{ messageId: "prose" }] },
    { code: "/** @type {number} */\nconst a = 1;", filename: "a.ts", errors: [{ messageId: "prose" }] },
    { code: "// Security:\nconst a = 1;", errors: [{ messageId: "prose" }] },
    { code: `// Security: ${"x".repeat(120)}\nconst a = 1;`, errors: [{ messageId: "prose" }] },
    { code: "/* Security: only line comments carry a constraint. */\nconst a = 1;", errors: [{ messageId: "prose" }] },
    { code: "const el = <div>{/* a JSX note */}</div>;", filename: "a.tsx", errors: [{ messageId: "prose" }] },
  ],
});
