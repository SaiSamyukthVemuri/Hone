const BLOCKED = /(^|\.)fonts\.(googleapis|gstatic)\.com$/i;

function hostFrom(arg) {
  if (!arg) return null;
  if (typeof arg === "string") {
    try {
      return new URL(arg).hostname;
    } catch {
      return null;
    }
  }
  if (arg instanceof URL) return arg.hostname;
  if (typeof arg === "object") return arg.hostname || arg.host || null;
  return null;
}

for (const mod of ["node:http", "node:https"]) {
  const m = require(mod);
  for (const method of ["request", "get"]) {
    const original = m[method];
    if (typeof original !== "function") continue;
    m[method] = function (...args) {
      const host = hostFrom(args[0]) || hostFrom(args[1]);
      if (typeof host === "string" && BLOCKED.test(host.split(":")[0])) {
        console.error(
          `\n[block-google-fonts] BLOCKED ${mod}.${method} -> ${host}\n` +
            "This build tried to reach Google Fonts. The fonts are self-hosted in\n" +
            "app/_fonts; see FONTS.md. Do not re-add next/font/google.\n",
        );
        throw new Error(
          `BLOCKED_GOOGLE_FONTS: refused ${mod}.${method} to ${host}`,
        );
      }
      return original.apply(this, args);
    };
  }
}

if (typeof globalThis.fetch === "function") {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function (input, init) {
    let host = null;
    try {
      const url =
        typeof input === "string" || input instanceof URL
          ? input
          : input && typeof input.url === "string"
            ? input.url
            : null;
      if (url) host = new URL(url).hostname;
    } catch {
      host = null;
    }
    if (typeof host === "string" && BLOCKED.test(host.split(":")[0])) {
      console.error(
        `\n[block-google-fonts] BLOCKED fetch -> ${host}\n` +
          "This build tried to reach Google Fonts. The fonts are self-hosted in\n" +
          "app/_fonts; see FONTS.md. Do not re-add next/font/google.\n",
      );
      return Promise.reject(
        new Error(`BLOCKED_GOOGLE_FONTS: refused fetch to ${host}`),
      );
    }
    return originalFetch(input, init);
  };
}
