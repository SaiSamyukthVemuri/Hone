export type GridPhotoVariant = "thumb" | "original";
export type RemintAttempt = 1 | 2;
export type RemintRequest = { variant: GridPhotoVariant; attempt: RemintAttempt };

export const GRID_PHOTO_REMINT_TIMEOUT_MS = 8000;

export type GridPhotoState = {
  key: string;
  stage: GridPhotoVariant | "broken";
  src: string | null;
  reminted: { thumb: boolean; original: boolean };
  pending: RemintRequest | null;
};

export type GridPhotoUrls = { previewUrl: string | null; thumbUrl: string | null };

export function gridPhotoKey(urls: GridPhotoUrls): string {
  return `${urls.previewUrl ?? ""}\n${urls.thumbUrl ?? ""}`;
}

export function initialGridPhoto(urls: GridPhotoUrls): GridPhotoState {
  const reminted = { thumb: false, original: false };
  const key = gridPhotoKey(urls);
  if (!urls.previewUrl) return { key, stage: "broken", src: null, reminted, pending: null };
  if (urls.thumbUrl) return { key, stage: "thumb", src: urls.thumbUrl, reminted, pending: null };
  return { key, stage: "original", src: urls.previewUrl, reminted, pending: null };
}

export function currentGridPhoto(state: GridPhotoState, urls: GridPhotoUrls): GridPhotoState {
  return state.key === gridPhotoKey(urls) ? state : initialGridPhoto(urls);
}

function giveUp(state: GridPhotoState, urls: GridPhotoUrls, variant: GridPhotoVariant): GridPhotoState {
  const reminted = { ...state.reminted, [variant]: true };
  if (variant === "thumb" && urls.previewUrl) {
    return { ...state, stage: "original", src: urls.previewUrl, reminted, pending: null };
  }
  return { ...state, stage: "broken", src: null, reminted, pending: null };
}

export function onGridPhotoError(
  state: GridPhotoState,
  urls: GridPhotoUrls,
): { state: GridPhotoState; remint: RemintRequest | null } {
  if (state.stage === "broken" || state.pending) return { state, remint: null };
  const variant = state.stage;
  if (!state.reminted[variant]) {
    const remint: RemintRequest = { variant, attempt: 1 };
    return { state: { ...state, pending: remint }, remint };
  }
  return { state: giveUp(state, urls, variant), remint: null };
}

export function onGridPhotoRemint(
  state: GridPhotoState,
  urls: GridPhotoUrls,
  variant: GridPhotoVariant,
  url: string | null,
): GridPhotoState {
  if (!state.pending || state.pending.variant !== variant) return state;
  if (url) return { ...state, src: url, reminted: { ...state.reminted, [variant]: true }, pending: null };
  return giveUp(state, urls, variant);
}

export function onGridPhotoRemintFailed(
  state: GridPhotoState,
  urls: GridPhotoUrls,
  variant: GridPhotoVariant,
  attempt: RemintAttempt,
): { state: GridPhotoState; remint: RemintRequest | null } {
  const p = state.pending;
  if (!p || p.variant !== variant || p.attempt !== attempt) return { state, remint: null };
  if (attempt === 1) {
    const remint: RemintRequest = { variant, attempt: 2 };
    return { state: { ...state, pending: remint }, remint };
  }
  return { state: giveUp(state, urls, variant), remint: null };
}
