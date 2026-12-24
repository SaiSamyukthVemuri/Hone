const ASK_TIMEOUT_MS = 2_500;

// Constraint: no answer means "not treating", so the sound plays as normal.
export async function askTreating(): Promise<boolean> {
  try {
    const res = await fetch("/api/sounds/treating", { cache: "no-store", credentials: "same-origin", redirect: "manual", signal: AbortSignal.timeout(ASK_TIMEOUT_MS) });
    return res.ok && ((await res.json()) as { treating?: unknown } | null)?.treating === true;
  } catch {
    return false;
  }
}
