import assert from "node:assert/strict";
import { createReadStream, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { documentWorkerHeaders } from "../../lib/document-review/policy.ts";
import { buildGlobalSecurityHeaders } from "../../lib/security/headers.ts";

import { checkedLine } from "../../public/document-review/handwriting.mjs";

const uncertain = [{ text: "Short", score: 35 }, { text: "Shart", score: 59 }];
assert.equal(await checkedLine(uncertain, async () => "Unrelated words"), "");
assert.equal(await checkedLine(uncertain, async () => "Short"), "Short");
assert.equal(await checkedLine([{ text: "a b c d e f", score: 98 }], async () => "a b c d e f"), "");
const ink = {
  Chin: [169,"M52 16 C43 5 21 21 18 41 Q16 69 50 51 M73 12 L61 56 Q81 15 89 36 L86 56 M106 33 L101 55 M110 19 L111 20 M123 30 L118 55 Q141 11 145 39 L143 56"],
  Arm: [174,"M11 56 L43 14 Q47 25 49 55 M21 42 L53 42 M69 34 L63 56 Q76 24 88 34 M101 31 L95 56 Q114 13 118 42 L115 56 Q135 12 140 42 Q139 59 150 51"],
  Lee: [136,"M37 11 Q29 29 18 55 L54 54 M58 45 Q78 42 76 33 C71 22 47 51 62 55 Q71 59 81 50 M88 45 Q112 37 105 31 C93 26 81 51 95 55 Q104 57 115 50"],
  Lip: [127,"M38 14 Q26 27 19 53 L52 53 M70 29 L63 52 M73 15 L74 16 M89 31 L76 69 M86 41 C114 3 119 61 85 51"],
};
const additional = {
  Jaw: [154,"M23 14 Q37 11 54 12 M42 15 Q41 55 27 58 Q14 61 13 47 M83 36 C76 22 60 36 59 48 Q58 69 85 29 Q78 63 89 53 M100 32 Q99 79 118 34 Q125 81 140 28"],
  Neck: [154,"M16 56 Q22 36 23 12 L45 54 L54 11 M63 46 Q88 39 78 31 Q68 27 62 46 Q60 64 82 52 M111 33 C98 18 75 69 108 51 M130 12 L118 56 M142 29 L123 43 L139 56"],
  Leg: [129,"M38 12 L24 54 L55 54 M60 45 Q86 37 77 31 Q67 25 60 45 Q55 61 78 51 M109 37 Q103 24 93 35 C77 62 101 57 112 30 L103 61 Q96 80 79 64"],
  Brow: [198,"M23 13 L17 55 M21 14 C55 9 54 32 24 33 C67 24 55 61 13 54 M68 32 L64 55 Q75 26 89 33 M109 31 C98 21 82 56 101 56 C113 57 125 31 109 31 M130 31 Q131 78 151 35 Q159 74 179 29"],
};
const cases = [
  ["machine", "Senior 3G\nThermo Flash\nH.F. time 0.04 s\nH.F. intensity 32%\nPulse 2",
    { model: "Senior 3G", mode: "Thermo Flash", hf_pulse_time: "0.04", hf_intensity: "32", pulse_count: "2" }],
  ["machine", "Junior 3G\nFlash Thermo\nH.F. time 0.04 s\nH.F. intensity 32%\nPulse 2",
    { model: "Junior 3G", mode: "Flash Thermo", hf_pulse_time: "0.04", hf_intensity: "32", pulse_count: "2" }],
  ["machine", "Senior 3G\nMicroFlash\nH.F. time 0.040 s\nH.F. intensity 32%\nPulse 2",
    { model: "Senior 3G", mode: "MicroFlash", hf_pulse_time: "0.040", hf_intensity: "32", pulse_count: "2" }],
  ["machine", "Senior 3G\nMultiPlex\nH.F. warming intensity 11%\nH.F. time 0.043 s\nPulse 2\nH.F. warming time 1.8 s\nH.F. intensity 76%",
    { model: "Senior 3G", mode: "MultiPlex", warming_time: "1.8", warming_intensity: "11", hf_pulse_time: "0.043", hf_intensity: "76", pulse_count: "2" }],
  ["machine", "Senior 3G\nElectrolysis\nGlv time 10 s\nGlv mA 0.45 mA",
    { model: "Senior 3G", mode: "Electrolysis", galvanic_time: "10", galvanic_current: "0.45" }],
  ["machine", "Junior 3G\nThermolysis\nH.F. time 0.12 s\nH.F. intensity 100%\nPulse 2",
    { model: "Junior 3G", mode: "Thermolysis", hf_pulse_time: "0.12", hf_intensity: "100", pulse_count: "2" }],
  ["insurance", "Member ID: SYN123\nAuthorization number: AUTH-871\nStarts: 2026-04-01\nEnds: 2026-12-31\nApproved visits: 12",
    { member_id: "SYN123", number: "AUTH-871", starts_on: "2026-04-01", ends_on: "2026-12-31", approved: "12", unit: "visits" }],
  ["receipt", "Vendor: Dectro\nDate: 2026-01-12\nSubtotal: 40.00\nHST: 5.20\nTotal: CAD 45.20",
    { vendor: "Dectro", date: "2026-01-12", currency: "CAD", total: "45.20", tax: "5.20" }],
  ["card", "Client: Lee Park\nArea: Chin\nLast visit: 2026-11-25\nProbe: F3\nReaction: Mild",
    { client_name: "Lee Park", treatment_area: "Chin", last_visit_date: "2026-11-25", probe_type: "F3", reaction: "Mild" }],
  ["card", "Chin", { treatment_area: "Chin" }, true],
  ...Object.keys(ink).map(word => ["card", word, { treatment_area: word }, true, ink[word]]),
  ...Object.keys(additional).map(word => ["card", word, { treatment_area: word }, true, additional[word], true]),
];
const dir = mkdtempSync(join(tmpdir(), "hone-scan-"));
const requests = [];
const errors = [];
const worker = documentWorkerHeaders(true)[0];
const defaults = buildGlobalSecurityHeaders({ env: "production", supabaseUrl: null });
const server = createServer((req, res) => {
  const path = req.url;
  requests.push(path);
  for (const { key, value } of defaults) res.setHeader(key, value);
  if (path === "/") {
    res.setHeader("Set-Cookie", "fixture=signed-in; HttpOnly; SameSite=Strict; Path=/");
    res.setHeader("Content-Type", "text/html");
    return res.end('<meta name="viewport" content="width=device-width"><main></main><script type="module" src="/fixture.js"></script>');
  }
  if (req.method !== "GET" || !/^\/[a-zA-Z0-9._/-]+$/.test(path) || path.includes("..")) return res.writeHead(400).end();
  // Constraint: Hone routes these files through the signed-in middleware.
  if (path.startsWith("/document-review/") && req.headers.cookie !== "fixture=signed-in") {
    errors.push("Missing local fixture session");
    return res.writeHead(401).end();
  }
  const base = path.startsWith("/document-review/") ? "public" : dir;
  const file = resolve(base, "." + path);
  const info = statSync(file, { throwIfNoEntry: false });
  if (!info?.isFile()) return res.writeHead(404).end();
  if (path === worker.source) for (const { key, value } of worker.headers) res.setHeader(key, value);
  res.setHeader("Content-Type", ({ ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json",
    ".wasm": "application/wasm" })[extname(path)] ?? "application/octet-stream");
  res.setHeader("Content-Length", info.size);
  createReadStream(file).pipe(res);
});

let browser;
try {
  execFileSync(process.execPath, ["scripts/document-review/build-fixture.mjs", dir], { stdio: "inherit" });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  const startBrowser = async () => {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined,
      args: process.env.HONE_OCR_SMALL_RUNNER ? ["--single-process", "--no-zygote", "--disable-gpu", "--js-flags=--wasm-lazy-compilation --liftoff-only"] : [] });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.on("pageerror", e => errors.push(e.name));
    page.on("request", req => {
      if (new URL(req.url()).origin !== origin || req.method() !== "GET" || req.postData()) errors.push("Unexpected request");
    });
    await page.goto(origin);
    await expect(page.locator("button")).toHaveCount(1);
    return page;
  };
  let page = await startBrowser();
  assert.equal(requests.some(path => path.includes("/document-review/")), false);
  const button = name => page.getByRole("button", { name, exact: true });
  let expected = 0, correct = 0, extras = 0, abstained = 0;
  for (const [index, [kind, lines, fields, handwritten, strokes, challenge]] of cases.entries()) {
    if (handwritten && (!strokes || challenge) && process.env.HONE_OCR_SMALL_RUNNER) {
      // Constraint: The smaller test host cannot retain both engines in the same browser process.
      await browser.close();
      page = await startBrowser();
    }
    if (index === 3) await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByLabel("Tool", { exact: true }).selectOption(kind);
    await page.locator("button[aria-expanded=false]").click();
    const doc = page.getByRole("textbox", { name: "Document text" });
    await expect(doc).toHaveValue("");
    const image = await page.evaluate(({ handwritten, lines, strokes }) => {
      const c = document.createElement("canvas");
      c.width = strokes ? strokes[0] * 2 : handwritten ? 180 : 690;
      c.height = strokes ? 154 : handwritten ? 72 : Math.max(270, 30 + 48 * lines.split("\n").length);
      const x = c.getContext("2d");
      x.fillStyle = "white";
      x.fillRect(0, 0, c.width, c.height);
      if (strokes) {
        x.scale(2, 2);
        x.lineWidth = 3.5;
        x.strokeStyle = "#122952";
        x.lineCap = x.lineJoin = "round";
        x.stroke(new Path2D(strokes[1]));
        return c.toDataURL().split(",")[1];
      }
      x.fillStyle = "black";
      x.font = handwritten ? "italic 52px serif" : "32px Arial";
      lines.split("\n").forEach((line, i) => x.fillText(line, 18, 50 + 48 * i));
      return c.toDataURL().split(",")[1];
    }, { handwritten, lines, strokes });
    await page.locator("input[type=file]").setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: Buffer.from(image, "base64") });
    if (kind === "card") await page.locator("fieldset select").selectOption(handwritten ? "Area" : "");
    const start = performance.now();
    const before = requests.length;
    await button(handwritten ? "Read handwritten line" : "Read image").click();
    if (handwritten) {
      const suggestion = page.getByLabel("Check the handwritten area");
      await expect.poll(async () => errors[0] || await suggestion.count() || await page.getByRole("alert").count(),
        { timeout: 95000, intervals: [100, 250, 500] }).toBeTruthy();
      assert.deepEqual(errors, []);
      await expect(doc).toHaveValue("");
      await expect(page.locator("[data-field]")).toHaveCount(0);
      if (challenge && await page.getByRole("alert").isVisible()) {
        await expect(page.getByRole("alert")).toHaveText("No reliable match. Enter this line by hand.");
        await expect(button("Add checked line")).toHaveCount(0);
        expected += 1;
        abstained += 1;
        console.log(JSON.stringify({ kind, sample: "drawn", expectedWord: lines, abstained: true,
          modelRequested: requests.slice(before).some(path => path.endsWith(".onnx")), ms: Math.round(performance.now() - start) }));
        await button("Close and clear").click();
        continue;
      }
      await expect(suggestion).toBeVisible();
      await button("Add checked line").click();
    }
    await expect.poll(async () => errors[0] || (await doc.inputValue() ? "read" : "waiting"),
      { timeout: 95000, intervals: [100, 250, 500] }).not.toBe("waiting");
    assert.deepEqual(errors, []);
    const time = Math.round(performance.now() - start);
    const result = await page.locator("[data-field]").evaluateAll(nodes => Object.fromEntries(nodes.map(n => [n.dataset.field, n.textContent])));
    const matches = Object.entries(fields).filter(([key, value]) => result[key] === value).length;
    expected += Object.keys(fields).length;
    correct += matches;
    extras += Object.keys(result).filter(key => !Object.hasOwn(fields, key)).length;
    console.log(JSON.stringify({ kind, sample: strokes ? "drawn" : handwritten ? "italic" : "print",
      modelRequested: requests.slice(before).some(path => path.endsWith(".onnx")),
      matches, expected: Object.keys(fields).length, ms: time, text: await doc.inputValue(), result }));
    if (kind === "machine") {
      await doc.fill(lines.replace(/\d+%|0\.45 mA/, "123%"));
      await button("Check fields").click();
      await expect(page.locator("[data-field]")).toHaveCount(0);
    }
    if ((kind === "card" && !handwritten) || kind === "receipt") {
      const apply = button(kind === "receipt" ? "Fill expense draft" : "Prepare import row");
      if (matches !== Object.keys(fields).length) {
        await doc.fill(lines);
        await button("Check fields").click();
      }
      await expect(apply).toBeDisabled();
      await page.getByRole("checkbox").check();
      await doc.fill(lines + "\n");
      await expect(apply).toHaveCount(0);
      await button("Check fields").click();
      await expect(apply).toBeDisabled();
      await page.getByRole("checkbox").check();
      await apply.click();
      assert.deepEqual(JSON.parse(await page.locator("output").textContent()), fields);
    } else {
      await button("Close and clear").click();
    }
    await expect(doc).toHaveCount(0);
  }
  console.log(JSON.stringify({ correct, expected, abstained, extras, unexpected: errors, requests: requests.length }));
  assert.deepEqual(errors, []);
  assert.equal(extras, 0);
  assert.equal(correct, expected - abstained, "Check each synthetic OCR mismatch above");
  assert.ok(abstained <= 1, "At least three of the four additional words must be read exactly");
} finally {
  await browser?.close();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
