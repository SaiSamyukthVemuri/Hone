"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload, loaded by `node --require` */
// Preloaded into every unit-lane worker by vitest.config.ts (`test.execArgv`).
//
// With `pool: "forks"` and isolation on, each of the ~1,700 test files gets a
// new Node process that compiles the same dependencies again (vitest's runtime,
// react-dom, next, @sentry/nextjs, stripe, jsdom ...). This turns on Node's
// compile cache (https://nodejs.org/api/module.html#module-compile-cache) so a
// worker reuses the V8 bytecode an earlier worker made for the same file.
//
// It changes no test, pool, isolation or module behaviour: Node checks each
// entry against the file's current source and recompiles on a mismatch, so a
// stale or missing cache only costs time. Code Vitest transforms itself (app
// source, test files) does not go through Node's loader and is unaffected.
// NODE_DISABLE_COMPILE_CACHE=1 turns it off.
const path = require("node:path");
const nodeModule = require("node:module");

const { enableCompileCache, flushCompileCache, constants } = nodeModule;
const status = constants?.compileCacheStatus;
if (typeof enableCompileCache === "function" && typeof flushCompileCache === "function" && status) {
  const result = enableCompileCache(path.resolve(__dirname, "../../node_modules/.cache/vitest-node-compile-cache"));
  if (result.status === status.ENABLED || result.status === status.ALREADY_ENABLED) {
    // Node writes the cache when a process exits normally, but Vitest stops each
    // finished worker with SIGTERM (then SIGKILL 500 ms later), and a process
    // killed by a signal writes nothing. So on SIGTERM write the cache, then exit
    // the way Vitest's own worker does under --cpu-prof. `process.exit` is
    // captured now because Vitest later replaces it with a function that throws.
    const exit = process.exit.bind(process);
    process.once("SIGTERM", () => {
      try {
        flushCompileCache();
      } finally {
        exit();
      }
    });
  }
}
