// Security: emit fixed labels and booleans only; never echo input or parse errors.
import { readFileSync } from "node:fs";

try {
  const payload = JSON.parse(readFileSync(0, "utf8"));
  const entries = Array.isArray(payload) ? payload : payload.data ?? [payload];
  if (!Array.isArray(entries)) throw new Error();
  const endpoints = entries.map((entry) => {
    const url = new URL(entry.url);
    if (url.protocol !== "https:") throw new Error();
    return {
      enabled: entry.status === "enabled",
      sandbox: entry.livemode === false,
      hasQuery: Boolean(url.search),
      hasBypass: [...url.searchParams.keys()].some(
        (key) => key.toLowerCase() === "x-vercel-protection-bypass",
      ),
    };
  });
  console.log(JSON.stringify({ endpoints, morePages: payload.has_more === true }));
} catch {
  console.error("Webhook metadata unavailable. Raw output suppressed.");
  process.exitCode = 1;
}
