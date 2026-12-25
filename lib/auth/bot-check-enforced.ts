const KEEP_YES_MS = 10 * 60_000;
const KEEP_NO_MS = 60_000;
let known: { yes: boolean; until: number } | null = null;

export function forgetBotCheckReading(): void {
  known = null;
}

// Security: Supabase can be called directly, so only its own refusal proves the bot check.
export async function supabaseEnforcesBotCheck(): Promise<boolean> {
  if (known && known.until > Date.now()) return known.yes;
  const yes = await readBotCheck();
  known = { yes, until: Date.now() + (yes ? KEEP_YES_MS : KEEP_NO_MS) };
  return yes;
}

async function readBotCheck(): Promise<boolean> {
  try {
    // Constraint: the body names no address, so Supabase can send nothing whatever the answer is.
    const res = await fetch(process.env.NEXT_PUBLIC_SUPABASE_URL + "/auth/v1/otp", {
      method: "POST",
      headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    const answer = (await res.json()) as { error_code?: unknown; code?: unknown };
    return res.status === 400 && (answer.error_code === "captcha_failed" || answer.code === "captcha_failed");
  } catch {
    return false;
  }
}
