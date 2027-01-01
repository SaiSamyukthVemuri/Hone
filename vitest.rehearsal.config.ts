import path from "node:path";
import { defineConfig } from "vitest/config";
import "./e2e/helpers/local-env";

// One stage of the texting release rehearsal (docs/runbooks/sms-p0-activation.md, section 9). REHEARSAL_APP names the application tree
// that "@/" means, so the same stage file drives today's application and the new one. Run it through scripts/rehearse-texting-continuity.mjs.
const app = process.env.REHEARSAL_APP;
if (!app || !path.isAbsolute(app)) throw new Error("REHEARSAL_APP must be the absolute path of an application tree");

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/db/rehearsal/**/*.rehearsal.ts"],
    pool: "forks",
    fileParallelism: false,
    testTimeout: 300_000,
    hookTimeout: 60_000,
  },
  oxc: { jsx: { runtime: "automatic" } },
  server: { fs: { strict: false } },
  resolve: {
    alias: { "@": app, "server-only": path.resolve(__dirname, "./tests/stubs/server-only.ts") },
  },
});
