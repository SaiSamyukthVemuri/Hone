import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const BASE = "f2d4a5aa6053b34b0198d2806786868499580b18";
const REPO_ROOT = join(__dirname, "..", "..", "..");

const FIXTURES: Record<string, { file: string; sha256: string }> = {
  "app/(app)/calendar/actions.ts": {
    file: "tests/fixtures/b8-base-f2d4a5aa/calendar-actions.ts.txt",
    sha256: "636ab315b779a172eae35b5f86a90df2286cbff4bdcd526fd552390bf86a7738",
  },
  "app/(app)/calendar/postcare-auto-send.ts": {
    file: "tests/fixtures/b8-base-f2d4a5aa/postcare-auto-send.ts.txt",
    sha256: "359e903e7d50f3a6f2dfe88e474f4eb0af9700cc1e2597e5543c55f581af46c0",
  },
};

function showAtBase(path: string): string {
  const fx = FIXTURES[path];
  const text = readFileSync(join(REPO_ROOT, fx.file), "utf8");
  expect(createHash("sha256").update(text, "utf8").digest("hex"), `${fx.file} sha256`).toBe(
    fx.sha256,
  );
  return text;
}

function baseAvailable(): boolean {
  try {
    execFileSync("git", ["cat-file", "-e", `${BASE}^{commit}`], { cwd: REPO_ROOT });
    return true;
  } catch {
    return false;
  }
}

const codeOnly = (src: string) =>
  src
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l) && !/^\s*\*/.test(l))
    .join("\n");

describe("STATE C2 — the OLD application claimed before it sent", () => {
  it("the frozen fixtures are byte-identical to the real base (full clone only)", () => {
    if (!baseAvailable()) {
      for (const [, fx] of Object.entries(FIXTURES)) {
        const text = readFileSync(join(REPO_ROOT, fx.file), "utf8");
        expect(createHash("sha256").update(text, "utf8").digest("hex"), fx.file).toBe(
          fx.sha256,
        );
      }
      return;
    }
    for (const [path, fx] of Object.entries(FIXTURES)) {
      const real = execFileSync("git", ["show", `${BASE}:${path}`], {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      });
      expect(createHash("sha256").update(real, "utf8").digest("hex"), path).toBe(fx.sha256);
    }
  });

  it("OLD MANUAL: the direct claim UPDATE precedes sendPostcareToClient", () => {
    const src = codeOnly(showAtBase("app/(app)/calendar/actions.ts"));
    const start = src.indexOf("export async function sendPostcareEmailAction");
    expect(start, "the old action must exist at the base").toBeGreaterThan(-1);
    const body = src.slice(start);

    const claim = body.indexOf("postcare_email_claimed_at:");
    const provider = body.indexOf("sendPostcareToClient(");
    expect(claim, "old manual claim UPDATE not found").toBeGreaterThan(-1);
    expect(provider, "old provider call not found").toBeGreaterThan(-1);
    expect(
      claim,
      "the old claim write must precede the provider call, or 42501 would " +
        "arrive too late to prevent an email",
    ).toBeLessThan(provider);

    expect(body.slice(0, provider)).toMatch(/\.from\("appointments"\)[\s\S]{0,120}\.update\(/);
  });

  it("OLD AUTO: the direct claim UPDATE precedes sendPostcareToClient", () => {
    const src = codeOnly(showAtBase("app/(app)/calendar/postcare-auto-send.ts"));
    const claim = src.indexOf("postcare_email_claimed_at:");
    const provider = src.indexOf("await send({");
    expect(claim, "old auto claim UPDATE not found").toBeGreaterThan(-1);
    expect(provider, "old auto provider call not found").toBeGreaterThan(-1);
    expect(claim).toBeLessThan(provider);
    expect(src.slice(0, provider)).toMatch(/\.from\("appointments"\)[\s\S]{0,120}\.update\(/);
  });

  it("the CURRENT tree no longer contains those old direct writers", () => {
    const now = codeOnly(
      readFileSync(join(REPO_ROOT, "app/(app)/calendar/postcare-auto-send.ts"), "utf8"),
    );
    expect(now).not.toMatch(/\.from\("appointments"\)[\s\S]{0,120}\.update\(/);
    expect(now).toMatch(/claim_postcare_send/);
  });
});
