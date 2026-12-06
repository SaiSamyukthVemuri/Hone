"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload, loaded through NODE_OPTIONS */

const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const path = require("node:path");
const tls = require("node:tls");
const { Duplex } = require("node:stream");

const FAKE_KEY = Symbol.for("hone.e2e.twilioEgressFake");

const TWILIO_HOST = /(^|\.)twilio\.com\.?$/i;

const AMBIGUOUS_503_SUFFIX = "0153";
const ACCEPT_SUFFIX = "0150";

function deployedEnvironmentSignal(env) {
  if (env.VERCEL === "1") return "VERCEL";
  if (env.VERCEL_ENV) return `VERCEL_ENV=${env.VERCEL_ENV}`;
  if (env.AWS_REGION || env.AWS_EXECUTION_ENV) return "AWS";
  if (env.KUBERNETES_SERVICE_HOST) return "KUBERNETES";
  return null;
}

function normalizeHost(host) {
  if (typeof host !== "string") return null;
  let h = host.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(1, h.indexOf("]"));
  const colon = h.lastIndexOf(":");
  if (colon > -1 && /^\d+$/.test(h.slice(colon + 1))) h = h.slice(0, colon);
  return h;
}

function isTwilioHost(host) {
  const h = normalizeHost(host);
  return h !== null && TWILIO_HOST.test(h);
}

const LOG = process.env.HONE_E2E_TWILIO_EGRESS_LOG || "";
let logDirReady = false;

function record(entry) {
  if (!LOG) return;
  try {
    if (!logDirReady) {
      fs.mkdirSync(path.dirname(LOG), { recursive: true, mode: 0o700 });
      logDirReady = true;
    }
    fs.appendFileSync(
      LOG,
      JSON.stringify({ t: new Date().toISOString(), pid: process.pid, ...entry }) + "\n",
      { mode: 0o600 },
    );
  } catch {
    // Recording is evidence, never a reason to break the server under test.
  }
}

function safePath(pathname) {
  if (typeof pathname !== "string") return null;
  return pathname.split(/[?#]/)[0].replace(/\/Accounts\/[^/]+/, "/Accounts/{sid}").slice(0, 200);
}

function last4(to) {
  const digits = typeof to === "string" ? to.replace(/\D/g, "") : "";
  return digits.length >= 4 ? digits.slice(-4) : null;
}

function modeFor(toLast4) {
  if (toLast4 === AMBIGUOUS_503_SUFFIX) return "ambiguous_503";
  if (toLast4 === ACCEPT_SUFFIX) return "accept";
  return "refuse";
}

function connectionRefused(host) {
  return Object.assign(
    new Error(`connect ECONNREFUSED ${host} (refused by the E2E Twilio egress fake)`),
    { code: "ECONNREFUSED", syscall: "connect", address: String(host) },
  );
}

function refusedSocket(via, host) {
  record({ kind: "refused", via, host: normalizeHost(host), mode: "refuse" });
  const socket = new net.Socket();
  const err = connectionRefused(host);
  setImmediate(() => {
    if (socket.listenerCount("error") > 0) socket.destroy(err);
    else socket.destroy();
  });
  return socket;
}

function requestTarget(args) {
  let url = null;
  let options = {};
  if (typeof args[0] === "string" || args[0] instanceof URL) {
    try {
      url = new URL(String(args[0]));
    } catch {
      url = null;
    }
    if (args[1] && typeof args[1] === "object" && typeof args[1] !== "function") options = args[1];
  } else {
    options = args[0] || {};
  }
  return { host: options.hostname || options.host || (url ? url.hostname : null) };
}

function netTarget(args) {
  const [a, b] = args;
  if (a && typeof a === "object") return a.path ? null : a.host || "localhost";
  if (typeof a === "number" || (typeof a === "string" && /^\d+$/.test(a))) {
    return typeof b === "string" ? b : "localhost";
  }
  return null;
}

function tlsTarget(args) {
  const [a, b, c] = args;
  if (a && typeof a === "object") return a.path ? null : a.host || a.servername || "localhost";
  if (typeof a === "number" || (typeof a === "string" && /^\d+$/.test(a))) {
    if (typeof b === "string") return b;
    if (b && typeof b === "object") return b.host || b.servername || "localhost";
    if (c && typeof c === "object") return c.host || c.servername || "localhost";
    return "localhost";
  }
  return null;
}

async function answerFetch(input, init, target) {
  const request = new Request(input, init);
  const isMessages = request.method === "POST" && /\/Messages\.json$/.test(target.pathname);
  let toLast4 = null;
  let bodyBytes = 0;
  if (isMessages) {
    const body = await request.text();
    bodyBytes = Buffer.byteLength(body);
    toLast4 = last4(new URLSearchParams(body).get("To"));
  }
  const mode = isMessages ? modeFor(toLast4) : "refuse";
  record({
    kind: isMessages ? "message" : "refused",
    via: "fetch",
    host: normalizeHost(target.hostname),
    path: safePath(target.pathname),
    mode,
    toLast4,
    bodyBytes,
  });
  if (mode === "ambiguous_503") {
    return new Response(JSON.stringify({ code: 20503, message: "Service unavailable", status: 503 }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  }
  if (mode === "accept") {
    const sid = "SM" + require("node:crypto").randomBytes(16).toString("hex");
    return new Response(JSON.stringify({ sid, status: "queued" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  }
  throw new TypeError("fetch failed", { cause: connectionRefused(target.hostname) });
}

function install() {
  for (const [mod, label] of [
    [http, "http"],
    [https, "https"],
  ]) {
    const originalRequest = mod.request;
    const originalGet = mod.get;
    const refusedRequest = (via, args) => {
      const { host } = requestTarget(args);
      if (!isTwilioHost(host)) return null;
      record({ kind: "refused", via, host: normalizeHost(host), mode: "refuse" });
      const req = originalRequest.call(http, {
        host: "127.0.0.1",
        port: 9,
        path: "/",
        createConnection: () =>
          new Duplex({
            read() {},
            write(_chunk, _encoding, callback) {
              callback();
            },
          }),
      });
      setImmediate(() => req.destroy(connectionRefused(host)));
      return req;
    };
    mod.request = function fakedRequest(...args) {
      return refusedRequest(`${label}.request`, args) || originalRequest.apply(this, args);
    };
    mod.get = function fakedGet(...args) {
      const refused = refusedRequest(`${label}.get`, args);
      if (refused) {
        refused.end();
        return refused;
      }
      return originalGet.apply(this, args);
    };
  }

  const originalNetConnect = net.connect;
  const fakedNetConnect = function fakedNetConnect(...args) {
    const host = netTarget(args);
    if (isTwilioHost(host)) return refusedSocket("net.connect", host);
    return originalNetConnect.apply(this, args);
  };
  net.connect = fakedNetConnect;
  net.createConnection = fakedNetConnect;

  const originalTlsConnect = tls.connect;
  tls.connect = function fakedTlsConnect(...args) {
    const host = tlsTarget(args);
    if (isTwilioHost(host)) return refusedSocket("tls.connect", host);
    return originalTlsConnect.apply(this, args);
  };

  if (typeof globalThis.fetch === "function") {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = function fakedFetch(input, init) {
      let target = null;
      try {
        const raw =
          typeof input === "string" || input instanceof URL
            ? String(input)
            : input && typeof input.url === "string"
              ? input.url
              : null;
        if (raw) target = new URL(raw);
      } catch {
        target = null;
      }
      if (!target || !isTwilioHost(target.hostname)) {
        return originalFetch(input, init);
      }
      return Promise.resolve().then(() => answerFetch(input, init, target));
    };
  }
}

const signal = deployedEnvironmentSignal(process.env);
if (signal) {
  throw new Error(
    `[twilio-egress-fake] REFUSING TO START (pid ${process.pid}): this environment carries a ` +
      `deployed-runtime signal (${signal}). This fake is loaded only by the local browser lanes ` +
      "(E2E_WEB_SERVER_ENV), so the signal was inherited, not deployed. Unset it for the E2E run, " +
      "e.g. `env -u AWS_REGION -u AWS_EXECUTION_ENV -u KUBERNETES_SERVICE_HOST -u VERCEL " +
      "-u VERCEL_ENV npm run test:e2e`.",
  );
}
if (!globalThis[FAKE_KEY] || !globalThis[FAKE_KEY].active) {
  install();
  globalThis[FAKE_KEY] = { active: true };
}
