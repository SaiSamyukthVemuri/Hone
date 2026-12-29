import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function runTool(binary, args, overrides = {}) {
  const executable = fileURLToPath(new URL("../node_modules/.bin/" + binary, import.meta.url));
  const result = spawnSync(executable, args, {
    env: { ...process.env, ...overrides },
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    timeout: 120_000,
  });
  if (result.status !== 0) {
    const reason = result.error?.code ?? result.signal ?? "exit " + result.status;
    throw new Error(binary + " unavailable or failed (" + reason + "). Check the local workbench install and source files.");
  }
  try {
    return { data: JSON.parse(result.stdout), stderr: result.stderr };
  } catch {
    throw new Error(binary + " returned invalid JSON");
  }
}
