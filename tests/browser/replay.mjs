// Run with node --test tests/browser/replay.mjs. No server, Supabase, provider
// or credentials. Bundle the real forms and replace only action/analytics I/O.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium, webkit } from "@playwright/test";
import { build } from "vite";

const initial = "11111111-1111-4111-8111-111111111111";
const instant = Date.UTC(2026, 11, 1) + 6603;
const entry = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { PortalPaymentMethodForm } from "@/app/portal/PortalPaymentMethodForm";
  import { DemoForm } from "@/app/_components/DemoForm";
  import { ServiceSaveForm } from "@/app/(app)/settings/services/ServiceOrderList";
  const service = React.createElement(ServiceSaveForm, {
    initialSubmissionId: "${initial}", title: "Test service",
    saveAction: data => window.submitIntent("service", Object.fromEntries(data), Date.now()),
  }, React.createElement("input", { name: "name", defaultValue: "Consultation" }));
  const card = React.createElement(PortalPaymentMethodForm, { publishableKey: "test" });
  createRoot(document.querySelector("main")).render(location.pathname === "/card" ? card
    : location.pathname === "/demo" ? React.createElement(DemoForm) : service);
`;
const stubs = new Map([
  ["replay-entry", entry],
  ["./payment-method-actions", 'export const createCardSetupIntentAction = id => window.submitIntent("card", id, Date.now()); export const confirmCardPersistedAction = () => { throw Error("unexpected confirmation") }'],
  ["@stripe/react-stripe-js", 'export const Elements = () => "Payment form ready", PaymentElement = () => null, useElements = () => null, useStripe = () => null'],
  ["@stripe/stripe-js", 'export const loadStripe = async () => null'],
  ["next/navigation", 'export const useRouter = () => ({})'],
  ["@/app/actions/demo", 'export const submitDemoRequest = data => window.submitIntent("demo", data, Date.now())'],
  ["@/lib/analytics/public-event", "export const trackPublicEvent = () => {}"],
  ["./actions", "export const moveServiceAction = () => { throw Error('unexpected move') }"],
]);
const bundle = await build({
  configFile: false, logLevel: "error", publicDir: false,
  oxc: { jsx: { runtime: "automatic" } },
  plugins: [{
    name: "replay-bindings", enforce: "pre",
    resolveId(id, importer) {
      if (id.endsWith("/replay-entry")) return "\0replay-entry";
      if (id === "./actions" && !importer?.endsWith("/ServiceOrderList.tsx")) return;
      if (stubs.has(id)) return "\0" + id;
      if (id.startsWith("@/")) return this.resolve(process.cwd() + id.slice(1), importer);
    },
    load(id) { if (id.startsWith("\0")) return stubs.get(id.slice(1)); },
  }],
  build: { write: false, lib: { entry: "replay-entry", name: "fixture", formats: ["iife"] } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
});
const script = bundle[0].output.find(item => item.type === "chunk" && item.isEntry).code;

async function open(context, path, submit) {
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(instant);
  await page.route("**/*", route => route.request().resourceType() === "document"
    ? route.fulfill({ contentType: "text/html", body: "<main></main>" }) : route.abort());
  await page.exposeFunction("submitIntent", submit);
  await page.goto("https://fixture.invalid/" + path);
  await page.addScriptTag({ content: script });
  await page.locator(path === "card" ? "button" : "form").first().waitFor();
  return page;
}

const double = page => page.locator("form").evaluate(form => {
  form.requestSubmit();
  form.requestSubmit();
});

test("6603 shared service intent across tabs and sessions, 6604 lost demo answer, 6361 lost card setup answer", { timeout: 45000 }, async t => {
  const desktop = await chromium.launch();
  t.after(() => desktop.close());
  const mobile = await webkit.launch();
  t.after(() => mobile.close());
  const session = await desktop.newContext();
  const phone = await mobile.newContext({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } });
  const calls = [];
  const release = Promise.withResolvers();
  const allArrived = Promise.withResolvers();
  const save = async (op, body, time) => {
    calls.push({ op, body, time });
    if (calls.length === 3) allArrived.resolve();
    await release.promise;
    return { ok: true };
  };
  const pages = await Promise.all([session, session, phone].map(ctx => open(ctx, "service", save)));
  await Promise.all(pages.map(double));
  const timeout = setTimeout(() => allArrived.reject(Error("Missing tab submission")), 5000);
  try {
    await allArrived.promise;
    assert.equal(calls.length, 3);
    for (const call of calls) {
      assert.equal(call.op, "service");
      assert.equal(call.time, instant);
      assert.equal(call.body.submission_id, initial);
      assert.equal(call.body.name, "Consultation");
    }
  } finally {
    clearTimeout(timeout);
    release.resolve();
  }
  await Promise.all(pages.map(p => p.locator("form[aria-busy=false]").waitFor()));
  await Promise.all(pages.map(double));
  await Promise.all(pages.map(p => p.locator("form[aria-busy=false]").waitFor()));
  assert.equal(calls.length, 6);
  assert.equal(new Set(calls.map(c => c.body.submission_id)).size, 4);

  const keys = [];
  const demo = await open(session, "demo", async (op, data) => {
    keys.push(data.submissionId);
    if (keys.length === 1) throw Error("Response lost after commit");
    return { ok: true };
  });
  await demo.locator('[name="name"]').fill("Test");
  await demo.locator('[name="email"]').fill("test@example.test");
  await double(demo);
  await demo.getByText(/confirm your request/).waitFor();
  assert.equal(keys.length, 1);
  await double(demo);
  await demo.locator("form").waitFor({ state: "detached" });
  assert.ok(keys[0]);
  assert.deepEqual(keys, [keys[0], keys[0]]);

  const attempts = [];
  const card = await open(session, "card", async (op, id) => {
    attempts.push(id);
    if (attempts.length === 1) throw Error("SetupIntent answer lost");
    return { ok: true, clientSecret: "test", setupIntentId: "seti_1", stripeAccountId: "acct_test" };
  });
  const start = () => card.getByRole("button", { name: "Add card on file" }).evaluate(button => {
    button.click();
    button.click();
  });
  await start();
  await card.getByRole("button", { name: "Try again" }).click();
  assert.equal(attempts.length, 1);
  await card.clock.setFixedTime(instant + 3_600_000);
  await start();
  await card.getByText("Payment form ready").waitFor();
  assert.ok(attempts[0]);
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
});
