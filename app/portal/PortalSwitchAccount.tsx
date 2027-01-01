import { Button } from "@/components/ui/button";
import { portalLogoutAction, portalSwitchAction } from "./logout/actions";

// Security: names nothing about the signed-in client; showing it would disclose them.
export function PortalSwitchAccount({ studio }: { studio: { slug: string; name: string } | null }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-5 px-6">
      <h1 className="font-[var(--font-fraunces)] text-3xl">You’re signed in as someone else</h1>
      <p>
        This browser is signed in to a different client portal. To see your own visits
        {studio ? ` at ${studio.name}` : ""}, sign out and sign in with your email.
      </p>
      <div className="flex flex-wrap gap-3">
        {studio ? (
          <form action={portalSwitchAction}>
            <input type="hidden" name="studio" value={studio.slug} />
            <Button type="submit" variant="primary">Sign out and sign in to {studio.name}</Button>
          </form>
        ) : null}
        <form action={portalLogoutAction}><Button type="submit">Sign out</Button></form>
      </div>
    </main>
  );
}
