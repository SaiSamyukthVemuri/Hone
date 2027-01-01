import { getCurrentPortalSession } from "@/lib/portal/session";
import { photoCommand, photoResponse, profilePhotoEnabled } from "@/lib/portal/profile-photo";

export async function GET() {
  const session = profilePhotoEnabled() && await getCurrentPortalSession();
  return photoResponse(session ? (await photoCommand(session, "read"))?.path : null);
}
