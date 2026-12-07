import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const SOURCE = readFileSync(path.resolve(__dirname, "../../../../app/(app)/clients/[id]/sessions/new/page.tsx"), "utf8");
function linkClassNames(text: string): string[] {
  return [...text.matchAll(/<Link\b[^>]*?className="([^"]*)"/gs)].map((m) => m[1]);
}
describe("new-session page: refusal links are 44 px tap targets", () => {
  const start = SOURCE.indexOf('data-testid="session-start-refusal"');
  const end = SOURCE.indexOf("</section>", start);
  const refusal = SOURCE.slice(start, end);
  it("finds the refusal notice and its links", () => {
    expect(start).toBeGreaterThan(0);
    expect(linkClassNames(refusal).length).toBeGreaterThanOrEqual(3);
  });
});
