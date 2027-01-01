export function documentWorkerHeaders(enabled: boolean) {
  if (!enabled) return [];
  return [{
    source: "/document-review/read.worker.mjs",
    headers: [
      { key: "Content-Security-Policy", value: "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; frame-ancestors 'none'" },
      { key: "Referrer-Policy", value: "no-referrer" },
    ],
  }];
}
