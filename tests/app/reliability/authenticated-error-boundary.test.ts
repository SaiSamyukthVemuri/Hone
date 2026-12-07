import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReactNode } from "react";
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}));
vi.mock("next/link", async () => {
  const react = await import("react");
  return {
    default: (props: {
      href: string;
      className?: string;
      children?: ReactNode;
    }) =>
      react.createElement(
        "a",
        { href: props.href, className: props.className },
        props.children,
      ),
  };
});
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const AuthenticatedAreaError = (await import("@/app/(app)/error")).default;
const GlobalError = (await import("@/app/global-error")).default;
const SECRET_MESSAGE =
  'Failed to load clients: relation "clients" does not exist for chloe@example.com (LEAK-CANARY-A1)';
const SECRET_STACK = [
  "Error: " + SECRET_MESSAGE,
  "    at getClientsForStudio (/var/task/lib/supabase/queries.ts:235:20)",
  "    at ClientsPage (/var/task/app/(app)/clients/page.tsx:41:3)",
].join("\n");
function failure(digest?: unknown): Error & { digest?: string } {
  const error = new Error(SECRET_MESSAGE);
  error.stack = SECRET_STACK;
  if (digest !== undefined) {
    Object.assign(error, { digest });
  }
  return error as Error & { digest?: string };
}
function renderBoundary(digest?: unknown): string {
  return renderToStaticMarkup(
    createElement(AuthenticatedAreaError, {
      error: failure(digest),
      reset: () => undefined,
    }),
  );
}
function renderGlobal(digest?: unknown): string {
  return renderToStaticMarkup(
    createElement(GlobalError, { error: failure(digest) }),
  );
}
const RENDERERS: Array<[string, (digest?: unknown) => string]> = [
  ["app/(app)/error.tsx", renderBoundary],
  ["app/global-error.tsx", renderGlobal],
];
describe("no boundary renders raw error detail", () => {
  for (const [name, render] of RENDERERS) {
    it(`${name} renders neither the message nor the stack`, () => {
      const html = render("3142859661");
      expect(html).not.toContain("LEAK-CANARY-A1");
      expect(html).not.toContain("relation");
      expect(html).not.toContain("does not exist");
      expect(html).not.toContain("chloe@example.com");
      expect(html).not.toContain("Failed to load clients");
      expect(html).not.toContain("queries.ts");
      expect(html).not.toContain("/var/task");
      expect(html).not.toContain("    at ");
      expect(html).not.toContain("Error:");
      expect(html).toContain("3142859661");
    });
  }
});
describe("the support reference is shown only when it is safe", () => {
  for (const [name, render] of RENDERERS) {
    it(`${name} shows a digest carrying Next's error-code suffix`, () => {
      expect(render("3142859661@E394")).toContain("Reference: 3142859661@E394");
    });
    it(`${name} shows NO reference for a routing digest that carries a URL`, () => {
      const html = render("NEXT_REDIRECT;replace;/login;307;");
      expect(html).not.toContain("Reference");
      expect(html).not.toContain("/login");
      expect(html).not.toContain("NEXT_REDIRECT");
    });
    it(`${name} shows NO reference for free-form or PII-bearing text`, () => {
      for (const digest of [
        "chloe@example.com",
        "Failed to load clients: permission denied",
        "d9b4f0e2-1c3a-4f5b-8e7d-2a1b3c4d5e6f",
        "<script>alert(1)</script>",
        "4111111111111111",
        "90071992547409910",
      ]) {
        const html = render(digest);
        expect(html, digest).not.toContain("Reference");
        expect(html, digest).not.toContain(digest);
      }
    });
  }
});
function revokedProxy(): unknown {
  const { proxy, revoke } = Proxy.revocable({ digest: "42" }, {});
  revoke();
  return proxy;
}
describe("a non-Error throw does not break the boundary", () => {
  const THROWN: Array<[string, unknown]> = [
    ["null", null],
    ["undefined", undefined],
    ["a string", "boom"],
    ["a number", 42],
    ["a plain object", { message: "boom" }],
    ["an object with a hostile digest", { digest: { toString: () => "x" } }],
    [
      "a digest accessor that throws",
      {
        get digest(): string {
          throw new Error("accessor exploded");
        },
      },
    ],
    ["a revoked Proxy", revokedProxy()],
    [
      "a Proxy whose get trap throws",
      new Proxy(
        {},
        {
          get() {
            throw new Error("trap exploded");
          },
        },
      ),
    ],
  ];
  for (const [label, thrown] of THROWN) {
    it(`app/(app)/error.tsx survives ${label}`, () => {
      const render = () =>
        renderToStaticMarkup(
          createElement(AuthenticatedAreaError, {
            error: thrown as Error & { digest?: string },
            reset: () => undefined,
          }),
        );
      expect(render).not.toThrow();
      const html = render();
      expect(html).toContain("Something went wrong");
      expect(html).not.toContain("Reference");
      expect(html).not.toContain("undefined");
    });
    it(`app/global-error.tsx survives ${label}`, () => {
      const render = () =>
        renderToStaticMarkup(
          createElement(GlobalError, {
            error: thrown as Error & { digest?: string },
          }),
        );
      expect(render).not.toThrow();
      const html = render();
      expect(html).toContain("Something went wrong");
      expect(html).toContain("Reload the page");
      expect(html).not.toContain("Reference");
    });
  }
});
describe("the copy is honest about what it can promise", () => {
  for (const [name, render] of RENDERERS) {
    const html = render("3142859661");
    it(`${name} makes no absolute claim that nothing was saved or changed`, () => {
      for (const overpromise of [
        "Nothing was saved",
        "No data was changed",
        "Your data is safe",
        "no changes were made",
        "nothing has been lost",
      ]) {
        expect(html.toLowerCase(), overpromise).not.toContain(
          overpromise.toLowerCase(),
        );
      }
    });
  }
});
describe("recovery affordances", () => {
  it("global-error offers a reload, the only recovery available to it", () => {
    const html = renderGlobal("3142859661");
    expect(html).toContain("Reload the page");
    expect(html).toContain("<html");
    expect(html).toContain("<body");
  });
});
describe("the boundary cannot become a data surface", () => {
  it("app/(app)/error.tsx loads nothing and reads no request state", () => {
    const source = readSource("app/(app)/error.tsx");
    expect(source).not.toContain("createClient");
    expect(source).not.toContain("@/lib/supabase");
    expect(source).not.toContain("cookies(");
    expect(source).not.toContain("headers(");
    expect(source).not.toContain("fetch(");
  });
  it("app/global-error.tsx loads nothing either", () => {
    const source = readSource("app/global-error.tsx");
    expect(source).not.toContain("createClient");
    expect(source).not.toContain("@/lib/supabase");
    expect(source).not.toContain("fetch(");
  });
  it("neither boundary references error.message or error.stack at all", () => {
    for (const file of ["app/(app)/error.tsx", "app/global-error.tsx"]) {
      const code = stripComments(readSource(file));
      expect(code, file).not.toMatch(/error\s*\.\s*message/);
      expect(code, file).not.toMatch(/error\s*\.\s*stack/);
      expect(code, file).not.toMatch(/error\s*\.\s*name/);
      expect(code, file).not.toMatch(/JSON\s*\.\s*stringify\s*\(\s*error/);
      expect(code, file).not.toMatch(/String\s*\(\s*error\s*\)/);
      expect(code, file).not.toMatch(/\{\s*error\s*\.\s*digest\s*\}/);
    }
  });
});
function readSource(relative: string): string {
  return readFileSync(path.resolve(__dirname, "../../..", relative), "utf8");
}
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}
