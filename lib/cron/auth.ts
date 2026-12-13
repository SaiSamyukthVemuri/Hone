import { timingSafeEqual } from "crypto";

// Security: constant-time comparison; do not replace with !==.
export function isAuthorizedCronRequest(req: Request): boolean {
  if (process.env.KAPPA_OWNER_ACCEPTANCE === "true") return false;
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;

  const provided = req.headers.get("authorization");
  if (!provided) return false;

  const expected = `Bearer ${secret}`;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
