import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AGENTS_AUTHORED, AGENTS_TEMPLATE_REWRITE } from "../openwiki/helpers";

// AGENTS.md "Known OpenWiki 0.6.1 defect": every OpenWiki run rewrites the managed
// block from a template that says a scheduled GitHub Actions workflow refreshes the
// wiki. Until such a workflow is committed, that claim is false and must not land.

const ROOT = path.resolve(__dirname, "../..");
const TEMPLATE_CLAIM = /scheduled OpenWiki GitHub Actions workflow refreshes/i;

function managedBlock(text: string): string | null {
  const m = text.match(/<!-- OPENWIKI:START -->([\s\S]*?)<!-- OPENWIKI:END -->/);
  return m ? m[1] : null;
}

function scheduledWikiWorkflowExists(): boolean {
  const dir = path.join(ROOT, ".github/workflows");
  if (!existsSync(dir)) return false;
  return readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .some((f) => {
      const yml = readFileSync(path.join(dir, f), "utf8");
      return /openwiki/i.test(yml) && /^\s*schedule:/m.test(yml);
    });
}

/** Problems with an AGENTS.md text, given whether a scheduled wiki workflow exists. */
function wordingProblems(text: string, workflowExists: boolean): string[] {
  const block = managedBlock(text);
  if (block === null) return ["no OpenWiki managed block"];
  if (!workflowExists && TEMPLATE_CLAIM.test(block)) {
    return ["managed block claims a scheduled OpenWiki workflow that is not installed"];
  }
  return [];
}

describe("AGENTS.md does not carry OpenWiki's scheduled-workflow template sentence", () => {
  it("the committed AGENTS.md block matches what is installed", () => {
    const text = readFileSync(path.join(ROOT, "AGENTS.md"), "utf8");
    expect(wordingProblems(text, scheduledWikiWorkflowExists())).toEqual([]);
  });

  it("a template rewrite is refused while no scheduled workflow exists, and allowed once one does", () => {
    expect(wordingProblems(AGENTS_TEMPLATE_REWRITE, false)).toEqual([
      "managed block claims a scheduled OpenWiki workflow that is not installed",
    ]);
    expect(wordingProblems(AGENTS_TEMPLATE_REWRITE, true)).toEqual([]);
    expect(wordingProblems(AGENTS_AUTHORED, false)).toEqual([]);
  });

  it("the defect note's quotation of the sentence, outside the managed block, is not a violation", () => {
    const quoted = `${AGENTS_AUTHORED}\nThe template says "The scheduled OpenWiki GitHub Actions workflow refreshes the repository wiki."\n`;
    expect(wordingProblems(quoted, false)).toEqual([]);
  });
});
