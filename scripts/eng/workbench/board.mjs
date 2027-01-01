import { DEFAULT_REPO } from "../github-facts.mjs";

const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const labels = {
  HOLD: "Hold", ACTION: "Needs work", DEPENDENT: "Waiting on base", RUNNING: "Checks running",
  UNKNOWN: "Missing evidence", SUPERSEDED: "Superseded", DRAFT: "Draft", REVIEW: "Review needed", OPS_REVIEW: "OPS review",
};

function line(label, items) {
  return items?.length ? "<dt>" + label + "</dt><dd>" + items.map(escape).join(", ") + "</dd>" : "";
}

function card(row) {
  const e = row.evidence;
  const issue = ["HOLD", "ACTION"].includes(row.status);
  const links = ids => ids.map(n => "#" + n);
  return [
    '<article class="' + (issue ? "issue" : "normal") + '"><section>',
    '<a href="https://github.com/' + DEFAULT_REPO + '/pull/' + row.number + '">#' + row.number + '</a>',
    '<h2>' + escape(row.title) + '</h2><strong>' + labels[row.status] + '</strong></section>',
    '<p><code>' + escape(row.head.slice(0, 10)) + '</code> &nbsp; ' +
    (e.unavailable?.includes("offline") ? "CI and review unverified" : "CI " + escape(e.ci) + " &nbsp; Review " + escape(e.review)) +
    (row.draft && row.status !== "DRAFT" ? " &nbsp; Draft" : "") + '</p><dl>',
    line("Hold", row.hold ? [row.hold] : []),
    line("Git conflicts", links(row.conflicts)),
    line("Review after", links(row.after)),
    line("Replaced by", row.supersededBy ? links([row.supersededBy]) : []),
    line("Shared files", row.shared.map(s => "#" + s.with + " (" + s.paths + ")")),
    line("Assignments", row.assignments.map(a => a.agent + " · " + a.task + " · " + a.state)),
    line("Checks failed", e.failed), line("Running", e.pending), line("Missing success", e.missing),
    line("Unavailable", e.unavailable?.filter(name => name !== "offline")), line("Findings", e.fresh === undefined ? [] : [e.fresh + " current", e.carried + " carried"]),
    '</dl><details><summary>' + row.files.length + ' paths · ' + escape(row.headRef) + ' → ' + escape(row.baseRef) + '</summary>',
    '<pre>' + escape(row.head + "\nBase " + row.base + "\n\n" + row.files.join("\n")) + '</pre></details></article>',
  ].join("");
}

export function board(report) {
  const { rows } = report;
  const timestamp = new Intl.DateTimeFormat("en-CA", {
    day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Toronto", timeZoneName: "short",
  }).format(new Date(report.generated));
  const flagged = rows.filter(r => ["HOLD", "ACTION"].includes(r.status)).length;
  return [
    '<!doctype html><html lang="en"><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; base-uri &apos;none&apos;">',
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Hone · OPS review</title>',
    '<style>',
    'body{font:15px/1.5 system-ui,sans-serif;background:#f7f7f4;color:#202721;margin:4vw auto;max-width:920px;padding:0 18px}',
    'header{border-bottom:2px solid;padding-bottom:16px;margin-bottom:24px}header b{letter-spacing:.14em;font-size:12px}',
    'h1{font-size:clamp(28px,5vw,40px);letter-spacing:-.045em;margin:14px 0 4px}p,summary{color:#505a55;margin:8px 0}',
    'article{background:white;border:1px solid #dfe2dc;padding:20px;margin:14px 0;border-radius:12px;overflow-wrap:anywhere}',
    'section{display:flex;gap:12px;align-items:baseline}h2{font-size:16px;flex:1;margin:0}a{color:#155140;font-weight:650}',
    'strong{font-size:13px;background:#edf1ef;border-radius:5px;padding:4px 8px;white-space:nowrap}.issue strong{color:#8e2b13;background:#fff0e9}',
    'dl{display:grid;grid-template-columns:minmax(7em,18%) 1fr;font-size:14px;margin:12px 0}dt{font-weight:600}dd{margin:0 0 4px}',
    'details{border-top:1px solid #e9ebe5}summary,label,input{cursor:pointer}pre{white-space:pre-wrap;font-size:13px}',
    'input{accent-color:#155140}input:checked~.normal{display:none}@media(max-width:600px){section{flex-wrap:wrap}h2{order:3;flex-basis:100%}}',
    '</style><body><header><b>HONE &nbsp; / &nbsp; ENGINEERING</b><h1>OPS review queue</h1>',
    '<p>' + rows.length + ' pull requests · ' + escape(report.source) + ' · ' + escape(timestamp) + '</p>',
    '<p>' + escape(report.advisory) + '</p>',
    report.overlapChecked ? "" : "<b>Pairwise Git conflicts have not been checked.</b>",
    '</header><input type="checkbox" id="flag"><label for="flag"> Only holds and required fixes (' + flagged + ')</label>',
    ...rows.map(card), '</body></html>',
  ].join("\n");
}
