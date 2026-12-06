"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload, loaded by `node --require` */
const dns = require("node:dns");
const SENTRY_HOST = /(^|\.)sentry\.io\.?$/i;
function refusal(hostname) {
  return Object.assign(
    new Error(`getaddrinfo ENOTFOUND ${hostname} (sentry dns backstop: the guard let this through)`),
    { code: "ENOTFOUND", hostname },
  );
}
const originalLookup = dns.lookup;
dns.lookup = function backstopLookup(hostname, ...rest) {
  if (typeof hostname === "string" && SENTRY_HOST.test(hostname)) {
    const callback = rest[rest.length - 1];
    if (typeof callback === "function") process.nextTick(() => callback(refusal(hostname)));
    return {};
  }
  return originalLookup.call(this, hostname, ...rest);
};
const originalPromiseLookup = dns.promises.lookup;
dns.promises.lookup = function backstopPromiseLookup(hostname, ...rest) {
  if (typeof hostname === "string" && SENTRY_HOST.test(hostname)) {
    return Promise.reject(refusal(hostname));
  }
  return originalPromiseLookup.call(this, hostname, ...rest);
};
