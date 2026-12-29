import { ESLint } from "eslint";
import { expect, it } from "vitest";

const eslint = new ESLint();

async function violations(filePath: string, code: string) {
  const [result] = await eslint.lintText(code, { filePath });
  expect(result.fatalErrorCount).toBe(0);
  return result.messages.filter((m) => m.ruleId === "no-restricted-syntax").map((m) => m.message);
}

it.each(["app/(auth)/accept-invitation/page.tsx", "app/(app)/dashboard/page.tsx", "app/page.tsx"])(
  "keeps page props required and the type-only dialog guard active on %s",
  async (path) => {
    const bad = "export default function Page({ id }: { id?: string } = {}) { return id; }";
    const good = 'export default function Page({ id = "" }: { id?: string }) { return id; }';
    expect(await violations(path, bad)).toEqual([expect.stringContaining("page props")]);
    expect(await violations(path, good)).toEqual([]);
    expect(await violations(path, "declare const confirm: () => void;")).toHaveLength(1);
  },
  30_000,
);

it("prevents phone-only horizontal overhang in dashboard rows while permitting touch padding", async () => {
  const path = "app/(app)/dashboard/today-row.tsx";
  expect(await violations(path, 'export const row = "flex max-sm:-mr-2";')).toHaveLength(1);
  expect(await violations(path, 'export const row = "flex max-sm:-my-2 max-sm:pr-0";')).toEqual([]);
}, 30_000);

it.each(["app/page.tsx", "app/_components/marketing/article.tsx", "app/resources/guide/page.tsx"])(
  "checks keyboard focus on inline links in %s",
  async (path) => {
    const link = (style: string) => `export const link = <Link href="/" className="underline ${style}">Home</Link>;`;
    expect(await violations(path, link("hover:text-ink"))).toHaveLength(1);
    expect(await violations(path, link("focus-visible:outline-2"))).toEqual([]);
    expect(await violations(path, 'export const child = <span className="underline">Text</span>;')).toEqual([]);
  },
  30_000,
);
