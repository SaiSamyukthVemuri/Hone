import "server-only";
import { cookies } from "next/headers";

export const SELECTED_STUDIO_COOKIE = "hone_selected_studio";

const MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export async function readSelectedStudioId(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(SELECTED_STUDIO_COOKIE)?.value ?? null;
}

export async function setSelectedStudioId(studioId: string): Promise<void> {
  const jar = await cookies();
  jar.set({
    name: SELECTED_STUDIO_COOKIE,
    value: studioId,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE_SECONDS,
  });
}

export async function clearSelectedStudioId(): Promise<void> {
  const jar = await cookies();
  jar.delete(SELECTED_STUDIO_COOKIE);
}
