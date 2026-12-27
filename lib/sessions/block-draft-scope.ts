export const BLOCK_DRAFT_PREFIX = "hone:block-draft:";

// Security: only the signed-in practitioner and studio may read or write; sign-out leaves no scope.
let activeScope: string | null = null;

export const isBlockDraftScope = (scope: string): boolean => activeScope === scope;

export function tabStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function removeKeys(match: (key: string) => boolean): void {
  const s = tabStorage();
  if (!s) return;
  try {
    for (const key of Object.keys(s)) if (key.startsWith(BLOCK_DRAFT_PREFIX) && match(key)) s.removeItem(key);
  } catch {
  }
}

export function enterBlockDraftScope(scope: string): void {
  activeScope = scope;
  removeKeys((key) => !key.startsWith(`${BLOCK_DRAFT_PREFIX}${scope}|`));
}

export function endBlockDrafts(): void {
  activeScope = null;
  removeKeys(() => true);
}
