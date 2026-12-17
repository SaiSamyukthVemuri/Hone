// Typed handles on the two CI selectors. They are plain .mjs with no declarations; loading them through a computed
// specifier keeps the golden suite free of type suppressions (ADR golden-0004).
type Selection = { groups: string[]; extended: boolean; reason: string };
type Classification = Record<string, unknown> & { payment: boolean; golden_db: boolean; golden_paths: string[] };

const load = (file: string) => import(new URL(`../../scripts/${file}`, import.meta.url).href);

export const browserGroups = (await load("browser-groups.mjs")) as {
  BROWSER_GROUPS: Record<string, { specs: string[] }>;
  selectBrowserGroups(files: string[], opts?: { root?: string }): Selection;
};
export const classifier = (await load("classify-changes.mjs")) as { classify(files: string[]): Classification };
