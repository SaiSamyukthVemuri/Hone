import { createHash } from "node:crypto";
import { photoCommand, photoScope } from "@/lib/portal/profile-photo";
import { readProfile } from "@/lib/portal/profile-server";
import type { PortalSession } from "@/lib/portal/session";
import { PortalProfileForm, PortalProfilePhoto } from "./PortalProfileForm";
import styles from "./portal-home.module.css";

export async function PortalProfile({ session }: { session: PortalSession }) {
  const [profile, photo] = await Promise.all([
    readProfile(session).catch(() => null),
    photoCommand(session, "read").catch(() => null),
  ]);
  if (!profile) return <p role="status">We couldn’t load your profile. Please reload the page to try again.</p>;
  const image = photo?.path ? createHash("sha256").update(photo.path).digest("hex") : null;
  return <section className={styles.paper}>
    {photo && <PortalProfilePhoto
      key={image ?? "empty"}
      scope={photoScope(session)}
      image={image}
      grant={{ version: photo.version, wording: photo.wording, hash: photo.hash, withdraw: photo.withdraw }}
      initial={(profile.data.preferred_name || profile.data.name || "?").slice(0, 1).toUpperCase()}
    />}
    <PortalProfileForm profile={profile.data} revision={profile.revision} />
  </section>;
}
