import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
const read = (f: string) => readFileSync(path.join(process.cwd(), f), "utf8");
describe("HON-109 slice 2: controls that were silent now acknowledge", () => {
  it("Dashboard: Review session / row actions, and Practice capacity (container form, it is a two-column row)", () => {
    expect(read("app/(app)/dashboard/needs-attention-panel.tsx").match(/<PendingLink\b/g)).toHaveLength(3);
    expect(read("app/(app)/dashboard/needs-attention-panel.tsx")).toMatch(/<PendingLink[\s\S]{0,80}href=\{item\.action\.href\}/);
    expect(read("app/(app)/dashboard/secondary-stack.tsx")).toMatch(/<PendingContainerLink[\s\S]{0,80}href="\/dashboard\/capacity"/);
  });
  it("Clients: Add client and Details go through PendingLink; Details stays in place (query-only, no scroll)", () => {
    expect(read("app/(app)/clients/page.tsx")).toMatch(/<PendingLink[\s\S]{0,80}href="\/clients\/new"/);
    const d = read("app/(app)/clients/ClientsDirectory.tsx");
    expect(d).toMatch(/<PendingLink[\s\S]{0,200}scroll=\{false\}[\s\S]{0,200}aria-expanded=\{selected\}/);
  });
});
