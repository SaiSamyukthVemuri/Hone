import "server-only";
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { subscriptionTestInboxAllowed } from "@/lib/subscriptions/plans";
import type { MinimalEmailTransport } from "./e2e-fake-resend";

const name = "__Secure-hone-kappa-message";
const origin = "https://hone-staging-kappa.vercel.app";
const onKappa = () =>
  process.env.KAPPA_OWNER_ACCEPTANCE === "true" &&
  process.env.VERCEL_PROJECT_ID === "prj_9hobrfstLFazRbAr1sGHsfiJLlZl" &&
  process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "") === "https://ilchljxdcmizltvnjptz.supabase.co";

// Security: Kappa's only real email: a "[Test]" one to its approved inbox, from its production deployment alone.
export function isSubscriptionTestMail(message: { to: string | string[]; subject: string }): boolean {
  const { to, subject } = message;
  if (process.env.VERCEL !== "1" || process.env.VERCEL_ENV !== "production" || "cc" in message || "bcc" in message) return false;
  const inbox = (process.env.HONE_BILLING_TEST_RECIPIENT ?? "").trim().toLowerCase();
  const only = Array.isArray(to) ? (to.length === 1 ? to[0] : "") : to;
  return onKappa() && inbox !== "" && only.trim().toLowerCase() === inbox && subject.startsWith("[Test] ") &&
    subscriptionTestInboxAllowed(process.env, inbox);
}

async function ownerKey() {
  const salt = process.env.PORTAL_FINGERPRINT_SALT;
  if (!onKappa() || !salt) return null;
  const { getCurrentPractitionerWithStudio } = await import("@/lib/supabase/queries");
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (studio.slug !== "twin-profile-preview-pp1212" || practitioner.role !== "owner" ||
      !practitioner.active || !practitioner.user_id || practitioner.studio_id !== studio.id) return null;
  return createHmac("sha256", salt).update("kappa-inbox-v1/" + practitioner.user_id).digest();
}

export const inboxTransport: MinimalEmailTransport = {
  emails: { async send({ to, text, subject }) {
    const refused = { error: { message: "Synthetic inbox unavailable", statusCode: 403 } };
    if (typeof to !== "string" || !/^v6-(signup|waitlist)-[a-z0-9]{6,24}@twin\.example\.com$/i.test(to)) return refused;
    if (!text.includes(origin + "/portal/signup/") && !text.includes(origin + "/portal/verify/") &&
        !/confirmation code/i.test(subject)) return refused;
    try {
      const key = await ownerKey();
      if (!key) return refused;
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([cipher.update(JSON.stringify({ text, until: Date.now() + 600000 })), cipher.final()]);
      const value = Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
      if (value.length > 3600) return refused;
      (await cookies()).set(name, value, { httpOnly: true, secure: true, sameSite: "strict", path: "/kappa-inbox", maxAge: 600 });
      return { data: { id: randomUUID() }, error: null };
    } catch { return refused; }
  } },
};

export async function readInbox() {
  const key = await ownerKey();
  if (!key) return null;
  const raw = (await cookies()).get(name)?.value;
  if (!raw) return "";
  try {
    const b = Buffer.from(raw, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, b.subarray(0,12));
    decipher.setAuthTag(b.subarray(12,28));
    const message = JSON.parse(Buffer.concat([decipher.update(b.subarray(28)), decipher.final()]).toString());
    return message.until > Date.now() && typeof message.text === "string" ? message.text as string : "";
  } catch { return ""; }
}
