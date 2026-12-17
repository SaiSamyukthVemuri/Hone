import Link from "next/link";
import { Button, buttonClasses } from "@/components/ui/button";
import { portalSwitchAction } from "@/app/portal/logout/actions";

// Security: names nobody; the person at this device may not be the signed-in client.
export function SignedInChoice({ slug, studioName }: { slug: string; studioName: string }) {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-5 px-6">
      <p className="text-sm font-semibold">{studioName}</p>
      <h1 className="font-[var(--font-fraunces)] text-3xl">Someone is signed in on this device</h1>
      <p>Continue if that’s you. Booking for someone else? Sign out first.</p>
      <div className="flex flex-wrap gap-3">
        <Link href={`/book/${encodeURIComponent(slug)}/visit`} className={buttonClasses({ variant: "primary", className: "inline-flex items-center" })}>
          Continue as the signed-in client
        </Link>
        <form action={portalSwitchAction}>
          <input type="hidden" name="studio" value={slug} />
          <input type="hidden" name="next" value="book" />
          <Button type="submit">Sign out and book as someone else</Button>
        </form>
      </div>
    </main>
  );
}
