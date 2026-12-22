#!/usr/bin/env node

import { collectFacts, UNKNOWN } from "./github-facts.mjs";
import { reviewCompletionAtHead, ciAtHead, summarize } from "./review-provenance.mjs";
import { DEFAULT_EVIDENCE_DIR, isFolder, readReadiness, recordedPullRequests } from "./readiness-read.mjs";
import { renderHtml, renderText } from "./readiness-render.mjs";

const DIM = "[2m";
const RESET = "[0m";

function usage() {
  console.log(`
eng - read delivery state for one pull request, at its exact head

  npm run eng -- status <pr> [--json]
  npm run eng -- readiness [<pr> ...] [--html | --json] [--evidence <folder>]

status reports GitHub facts only. It does not decide release readiness, does
not record findings, and cannot merge.

readiness lists what each pull request still lacks at its exact commit, and
prints a page with --html. With no number it shows every pull request that has
an evidence file. It cannot approve, merge or write anything, and its exit code
only says whether everything could be read.
See docs/engineering/release-readiness.md.
`);
}

function renderHuman(facts) {
  const s = summarize(facts);
  const review = reviewCompletionAtHead(facts);
  const ci = ciAtHead(facts);
  const head = s.head === UNKNOWN ? UNKNOWN : String(s.head).slice(0, 10);
  const out = [];

  out.push("");
  out.push(`PR #${s.pr}`);
  out.push(`HEAD ${head}`);
  if (s.pullRequest !== UNKNOWN) {
    const pr = s.pullRequest;
    out.push(
      `STATE ${String(pr.state).toUpperCase()}${pr.isDraft ? " (draft)" : ""}${pr.mergedAt ? ` merged ${pr.mergedAt}` : ""}`,
    );
    out.push(`BASE ${pr.baseRef} @ ${String(pr.baseSha).slice(0, 10)}`);
  }

  const ciDetail =
    ci.status === "RED"
      ? ` failing: ${ci.failing.join(", ")}`
      : ci.status === "PENDING"
        ? ` pending: ${ci.pending.join(", ")}`
        : ` ${DIM}(${ci.reason})${RESET}`;
  out.push(`CI ${ci.status} @ ${head}${ciDetail}`);
  out.push(`  ${DIM}evidence: ${ci.completeness} collection, ${ci.atHead} run(s) bound to this head${RESET}`);

  out.push(`REVIEW ${review.status} @ ${head}`);
  out.push(`  ${DIM}${review.reason}${RESET}`);

  if (review.freshFindings !== UNKNOWN) {
    const bySev = s.findings.bySeverity;
    const sev = Object.keys(bySev).length
      ? ` (${Object.entries(bySev).sort().map(([k, v]) => `${k} ${v}`).join(", ")})`
      : "";
    out.push(`FRESH FINDINGS ${s.findings.fresh}${sev} ${DIM}raised at this head${RESET}`);
    out.push(
      `CARRIED ${s.findings.carried} ${DIM}raised at an earlier head; ${s.findings.reAnchored} of all comments are re-anchored and would read as current${RESET}`,
    );
    out.push(`ACKNOWLEDGEMENTS ${s.findings.acknowledgements} ${DIM}replies; never review completion${RESET}`);
  }
  out.push(
    `STALE REVIEW EVIDENCE ${review.staleEvidence?.length ?? UNKNOWN} ${DIM}bound to other heads${RESET}`,
  );
  const unauth = review.unauthorizedEvidence?.length ?? 0;
  if (unauth > 0) {
    out.push(`UNAUTHORIZED VERDICT-LIKE OBJECTS ${unauth} ${DIM}named this head but are not from the trusted reviewer${RESET}`);
    for (const u of review.unauthorizedEvidence) {
      out.push(`  ${DIM}${u.sourceType} ${u.sourceId} by ${u.actor} (id ${u.actorId})${RESET}`);
    }
  }

  if (review.freshFindings !== UNKNOWN && review.freshFindings.length) {
    out.push("");
    out.push("Findings raised at THIS head:");
    for (const f of review.freshFindings) {
      out.push(`  ${f.severity}  ${f.path}:${f.line}`);
      if (f.title) out.push(`      ${DIM}${f.title}${RESET}`);
    }
  }

  if (facts.unavailable.length) {
    out.push("");
    out.push("UNAVAILABLE (reported as UNKNOWN, never as none/clean):");
    for (const u of facts.unavailable) out.push(`  ${u.surface}: ${u.reason}`);
  }

  out.push("");
  out.push(
    `${DIM}Facts only. A positive state (GREEN/CLEAN) is emitted only from complete AND authorized evidence.${RESET}`,
  );
  out.push(`${DIM}Release readiness, findings state and stop laws are not evaluated here.${RESET}`);
  out.push("");
  return out.join("\n");
}

function runReadiness(argv) {
  const formats = { "--html": "html", "--json": "json" };
  let format = "text";
  let chosenDir = null;
  const prs = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (Object.hasOwn(formats, argv[i])) format = formats[argv[i]];
    else if (argv[i] === "--evidence" && argv[i + 1]) chosenDir = argv[++i];
    else if (/^[1-9]\d*$/.test(argv[i])) prs.push(Number(argv[i]));
    else {
      usage();
      return 2;
    }
  }
  if (chosenDir !== null && !isFolder(chosenDir)) {
    console.error(`There is no evidence folder at ${chosenDir}. Nothing was read.`);
    return 2;
  }
  const evidenceDir = chosenDir ?? DEFAULT_EVIDENCE_DIR;
  const wanted = prs.length ? [...new Set(prs)] : recordedPullRequests(evidenceDir);
  if (!wanted.length) {
    console.error(`Name a pull request. There are no evidence files in ${evidenceDir}.`);
    return 2;
  }
  const reports = wanted.map((pr) => readReadiness({ pr, evidenceDir }));
  const now = new Date();
  if (format === "json") console.log(JSON.stringify({ readAt: now.toISOString(), reports }, null, 2));
  else console.log(format === "html" ? renderHtml(reports, now) : renderText(reports, now));
  return reports.some((r) => r.error || !r.complete) ? 3 : 0;
}

if (process.argv[1] && process.argv[1].endsWith("cli.mjs")) {
  const argv = process.argv.slice(2);
  if (argv[0] === "readiness") {
    process.exitCode = runReadiness(argv.slice(1));
  } else runStatus(argv);
}

function runStatus(argv) {
  const json = argv.includes("--json");
  const args = argv.filter((a) => !a.startsWith("--"));
  const [command, pr] = args;

  if (command !== "status" || !pr || !/^\d+$/.test(pr)) {
    usage();
    process.exit(command ? 2 : 0);
  }

  const facts = collectFacts({ pr: Number(pr) });
  if (json) {
    console.log(JSON.stringify(summarize(facts), null, 2));
  } else {
    console.log(renderHuman(facts));
  }
  process.exit(facts.unavailable.length > 0 ? 3 : 0);
}

export { renderHuman };
