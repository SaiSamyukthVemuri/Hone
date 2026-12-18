import type { GridPhotoVariant } from "./grid-photo-recovery";

export function signedImageUrlPath(clientId: string, imageId: string, variant: GridPhotoVariant): string {
  return `/api/clients/${encodeURIComponent(clientId)}/images/${encodeURIComponent(imageId)}/signed-url?variant=${variant}`;
}

export async function fetchSignedImageUrl(input: {
  clientId: string;
  imageId: string;
  variant: GridPhotoVariant;
  signal: AbortSignal;
}): Promise<string | null> {
  const res = await fetch(signedImageUrlPath(input.clientId, input.imageId, input.variant), {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    redirect: "manual",
    signal: input.signal,
  });
  if (res.type === "opaqueredirect" || res.status !== 200) return null;
  const body: unknown = await res.json().catch(() => null);
  const url = body && typeof body === "object" ? (body as { url?: unknown }).url : null;
  return typeof url === "string" && url.length > 0 ? url : null;
}
