import type { Metadata } from "next";
import { MARKETING_PALETTE as PALETTE } from "@/app/_components/marketingNav";
import { readOptOutLink } from "@/lib/email/optional-email-opt-out-link";
import { confirmOptionalEmailOptOut } from "./actions";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function EmailOptOutPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ done?: string }>;
}) {
  const { token } = await params;
  const { done } = await searchParams;
  const link = await readOptOutLink(token);

  return (
    <main
      style={{ backgroundColor: PALETTE.bg, color: PALETTE.ink }}
      className="min-h-screen font-[var(--font-inter)]"
    >
      <section className="px-6 py-20 md:px-12 lg:px-16">
        <div className="mx-auto flex max-w-[640px] flex-col gap-6">
          {!link.ok ? (
            <>
              <h1 className="text-[32px] font-bold leading-tight">This link is not valid</h1>
              <p className="text-[16px] leading-relaxed">
                Please contact the studio if you want to stop their emails.
              </p>
            </>
          ) : done === "1" ? (
            <>
              <h1 className="text-[32px] font-bold leading-tight">You will not get rebooking reminders</h1>
              <p className="text-[16px] leading-relaxed">
                {link.studioName} will no longer email you reminders to book your next visit. Emails about
                appointments you book still arrive as usual.
              </p>
            </>
          ) : (
            <>
              <h1 className="text-[32px] font-bold leading-tight">Stop rebooking reminders</h1>
              <p className="text-[16px] leading-relaxed">
                {link.studioName} sometimes emails you a reminder to book your next visit. You can stop these
                reminders. Emails about appointments you book still arrive as usual.
              </p>
              {done === "error" ? (
                <p role="alert" className="text-[16px] leading-relaxed">
                  That did not go through. Please try again.
                </p>
              ) : null}
              <form action={confirmOptionalEmailOptOut}>
                <input type="hidden" name="token" value={token} />
                <button
                  type="submit"
                  className="rounded-md bg-[#0A0A0A] px-5 py-3 text-[14px] font-medium text-white"
                >
                  Stop rebooking reminders
                </button>
              </form>
            </>
          )}
        </div>
      </section>
    </main>
  );
}
