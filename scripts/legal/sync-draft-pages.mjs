import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";

const PUBLIC_DRAFTS_ONLY = [
  ["terms", "Terms of Service", "TERMS.md"],
  ["privacy", "Privacy Policy", "PRIVACY.md"],
  ["sms-terms", "SMS Terms", "SMS-TERMS.md"],
  ["dpa", "Data Processing Agreement", "DPA.md"],
  ["subprocessors", "Sub-processors", "SUBPROCESSORS.md"],
  ["security-overview", "Security and privacy overview", "SECURITY-PRIVACY-OVERVIEW.md"],
];

const dir = process.argv[2];
if (!dir) {
  console.error("usage: node scripts/legal/sync-draft-pages.mjs <drafts-dir>");
  process.exit(64);
}

const entries = PUBLIC_DRAFTS_ONLY.map(([slug, title, file]) => {
  const body = readFileSync(join(dir, file), "utf8");
  const sha256 = createHash("sha256").update(body, "utf8").digest("hex");
  return { slug, title, sha256, body };
});

const out = `export type LegalDraft = { slug: string; title: string; sha256: string; body: string };

export const LEGAL_DRAFTS: ReadonlyArray<LegalDraft> = ${JSON.stringify(entries, null, 2)};
`;
writeFileSync("app/legal/draft/_content.ts", out);
console.log(entries.map((e) => `${e.slug} ${e.sha256.slice(0, 12)}`).join("\n"));
