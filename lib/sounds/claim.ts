const KEY = "hone:sound-claims";
const MAX = 100;

function read(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function take(ids: readonly string[]): string[] {
  const held = read();
  const won = ids.filter((id) => !held.includes(id));
  if (won.length) {
    try { window.localStorage.setItem(KEY, JSON.stringify([...held, ...won].slice(-MAX))); } catch { return []; }
  }
  return won;
}

// Constraint: several tabs see the same notification, so only the tab that claims it first may sound.
export async function claimForSound(ids: readonly string[]): Promise<string[]> {
  if (!navigator.locks) return take(ids);
  return navigator.locks.request(KEY, () => take(ids));
}
