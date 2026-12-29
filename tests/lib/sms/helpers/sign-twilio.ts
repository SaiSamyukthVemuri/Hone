import { createHmac } from "node:crypto";

export function signTwilio(token: string, url: string, params: Record<string, string>): string {
  let payload = url;
  for (const key of Object.keys(params).sort()) payload += key + params[key];
  return createHmac("sha1", token).update(payload).digest("base64");
}
