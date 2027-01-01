"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- a CommonJS preload, loaded by `node --require` */
// The unit and DB lanes preload this file in each Vitest fork via `test.execArgv`.
//
// Each isolated test file runs in a new Node process. Node's compile cache
// lets later workers reuse V8 bytecode for dependencies such as Vitest itself.
// https://nodejs.org/api/module.html#module-compile-cache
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
