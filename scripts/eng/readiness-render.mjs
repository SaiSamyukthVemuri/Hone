import { STATES } from "./readiness.mjs";

const TONES = { done: "good", not_needed: "quiet", after_merge: "quiet", waiting: "wait", missing: "wait", stale: "wait", failed: "bad", unknown: "wait" };
const PROMISE = "This view only reads. It cannot approve, merge or change anything.";
const HAND = "Items marked Recorded by hand are what someone wrote down. This view has not checked them.";

const plain = (value) => String(value).replace(/\p{C}+/gu, " ");
const sentence = (n) => (n === 0 ? "Nothing open here. A person still decides." : n + (n === 1 ? " item open" : " items open"));
const mark = (entry) => plain(entry.text) + (entry.stale ? " (recorded for " + entry.commit.slice(0, 10) + ", check it still applies)" : "");
const next = (r) =>
  r.nextDecision ? mark(r.nextDecision) : r.firstOpen ? "None recorded. First open item: " + plain(r.firstOpen) : "None recorded.";
const readAt = (now) => now.toISOString().slice(0, 16).replace("T", " ") + " UTC";

export function renderText(reports, now) {
  const out = ["Release readiness, read " + readAt(now)];
  for (const r of reports) {
    out.push("");
    if (r.error) {
      out.push("#" + r.pr + "  Not known", "  " + plain(r.error));
      continue;
    }
    out.push("#" + r.pr + "  " + plain(r.title), "  Commit    " + r.head, "  Engineer  " + plain(r.engineer ?? "Not recorded"), "  " + sentence(r.openCount), "");
    for (const row of r.rows) {
      out.push("  " + STATES[row.state].word.padEnd(13) + row.label.padEnd(26) + row.source, " ".repeat(15) + plain(row.detail));
    }
    out.push("", "  Blockers       " + (r.blockers.length ? r.blockers.map(mark).join("\n                 ") : "None recorded"));
    out.push("  Next decision  " + next(r));
  }
  out.push("", HAND, PROMISE, "");
  return out.join("\n");
}

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (value) => plain(value).replace(/[&<>"']/g, (c) => ENTITIES[c]);

const STYLE = `
:root{color-scheme:light;--fg:oklch(20.5% 0 0);--muted:oklch(43.9% 0 0);--line:oklch(92.2% 0 0);--sunken:oklch(98.5% 0 0)}
*{box-sizing:border-box}
body{margin:0;background:var(--sunken);color:var(--fg);font:15px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:960px;margin:0 auto;padding:32px 20px 48px}
h1{font-size:26px;line-height:1.2;margin:0 0 4px;letter-spacing:-.01em}
h2{font-size:18px;line-height:1.35;margin:0}
h3{font-size:13px;margin:0 0 4px;color:var(--muted);font-weight:500}
p{margin:0}
.muted{color:var(--muted)}
.list{margin:24px 0 0;padding:0;list-style:none;border:1px solid var(--line);border-radius:12px;background:#fff;overflow:hidden}
.list li+li{border-top:1px solid var(--line)}
.list a{display:flex;gap:4px 16px;flex-wrap:wrap;justify-content:space-between;align-items:center;min-height:48px;padding:10px 16px;color:inherit;text-decoration:none;transition:background-color .12s}
.list a:hover{background:var(--sunken)}
a:focus-visible{outline:2px solid var(--fg);outline-offset:-2px;border-radius:8px}
article{margin-top:24px;border:1px solid var(--line);border-radius:12px;background:#fff;scroll-margin-top:16px}
header{padding:20px;border-bottom:1px solid var(--line)}
header a{display:inline-flex;align-items:center;min-height:44px;color:inherit;text-underline-offset:3px}
.open{font-weight:600;margin-top:8px}
.facts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-top:16px}
code{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;overflow-wrap:anywhere}
.rows{margin:0;padding:0;list-style:none}
.rows li{display:grid;grid-template-columns:190px 120px minmax(0,1fr);gap:4px 16px;padding:14px 20px;align-items:start}
.rows li+li{border-top:1px solid var(--line)}
.name{font-weight:500}
.detail{overflow-wrap:anywhere}
.source{font-size:13px}
.pill{justify-self:start;border-radius:999px;padding:2px 10px;font-size:13px;font-weight:500;white-space:nowrap}
.good{background:oklch(95% .052 163.051);color:oklch(43.2% .095 166.913)}
.wait{background:oklch(96.2% .059 95.617);color:oklch(41.4% .112 45.904)}
.bad{background:oklch(93.6% .032 17.717);color:oklch(39.6% .141 25.723)}
.quiet{background:oklch(92.2% 0 0);color:oklch(37.1% 0 0)}
.error{padding:20px}
footer{margin-top:24px;color:var(--muted);font-size:13px}
@media (max-width:640px){main{padding:24px 16px 40px}.facts{grid-template-columns:1fr}.rows li{grid-template-columns:minmax(0,1fr) auto;padding:14px 16px}.rows .detail{grid-column:1/-1}header{padding:16px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important}}
@media print{body{background:#fff}article{break-inside:avoid}}
`;

const heading = (r) => (r.error ? "#" + r.pr : "#" + r.pr + " " + esc(r.title));

function card(r) {
  if (r.error) return '<article id="pr-' + r.pr + '"><header><h2>' + heading(r) + '</h2></header><p class="error">Not known. ' + esc(r.error) + "</p></article>";
  const rows = r.rows
    .map(
      (row) =>
        '<li><span class="name">' + esc(row.label) + '</span><span class="pill ' + TONES[row.state] + '">' + STATES[row.state].word +
        '</span><div class="detail">' + esc(row.detail) + '<div class="source muted">' + esc(row.source) + "</div></div></li>",
    )
    .join("");
  const blockers = r.blockers.length ? r.blockers.map((b) => "<p>" + esc(mark(b)) + "</p>").join("") : "<p>None recorded</p>";
  return (
    '<article id="pr-' + r.pr + '"><header><h2>' + heading(r) + '</h2><p class="open">' + sentence(r.openCount) +
    '</p><a href="https://github.com/' + esc(r.repo) + "/pull/" + r.pr + '" rel="noreferrer">Open on GitHub</a>' +
    '<div class="facts"><div><h3>Commit</h3><code>' + esc(r.head) + "</code></div><div><h3>Engineer</h3><p>" + esc(r.engineer ?? "Not recorded") +
    "</p></div><div><h3>Blockers</h3>" + blockers + "</div><div><h3>Next decision</h3><p>" + esc(next(r)) + '</p></div></div></header><ul class="rows">' + rows + "</ul></article>"
  );
}

export function renderHtml(reports, now) {
  const index =
    reports.length > 1
      ? '<nav aria-label="Pull requests"><ul class="list">' +
        reports.map((r) => '<li><a href="#pr-' + r.pr + '"><span>' + heading(r) + '</span><span class="muted">' + (r.error ? "Not known" : sentence(r.openCount)) + "</span></a></li>").join("") +
        "</ul></nav>"
      : "";
  return (
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">" +
    "<title>Release readiness</title><style>" + STYLE + '</style></head><body><main><h1>Release readiness</h1><p class="muted">Read ' + readAt(now) +
    ". Run it again for the latest.</p>" + index + reports.map(card).join("") + "<footer><p>" + HAND + "</p><p>" + PROMISE + "</p></footer></main></body></html>\n"
  );
}
