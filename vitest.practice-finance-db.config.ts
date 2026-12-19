import { defineConfig } from "vitest/config";
import path from "node:path";

// Local-only lane for the provisional practice-expenses migration (Hone Financials).
// Needs PF_PG_URL pointing at a throwaway local Postgres; see tests/practice-finance-db.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/practice-finance-db/**/*.local.test.ts"],
    fileParallelism: false,
  },
  resolve: { alias: { "@": path.resolve(__dirname, "."), "server-only": path.resolve(__dirname, "./tests/stubs/server-only.ts") } },
});
