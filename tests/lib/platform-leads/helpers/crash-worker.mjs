import { registerHooks } from "node:module";
import { parentPort, workerData } from "node:worker_threads";

const root = new URL("../../../../", import.meta.url);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") specifier = "@/tests/stubs/server-only";
    if (specifier === "next/server") return next("next/server.js", context);
    if (specifier.startsWith("@/")) return next(new URL(specifier.slice(2) + ".ts", root).href, context);
    if (specifier.startsWith(".") && context.parentURL?.endsWith(".ts")) {
      return next(specifier + ".ts", context);
    }
    return next(specifier, context);
  },
});

const { deliverPlatformLeadAlert } = await import("@/lib/platform-leads/alert-delivery");
const outcome = await deliverPlatformLeadAlert(workerData.id, {
  admin: {
    rpc(fn, args) {
      return new Promise(resolve => {
        parentPort.once("message", resolve);
        parentPort.postMessage({ fn, args });
      });
    },
  },
  transport: { emails: { send() { throw new Error("Unexpected send before commit"); } } },
  env: { LEAD_ALERT_RECIPIENTS: workerData.to },
  appOrigin: () => "https://example.test",
});
throw new Error(`Worker unexpectedly completed with ${outcome.result}`);
