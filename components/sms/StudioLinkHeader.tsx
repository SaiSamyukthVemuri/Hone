import { studioLinkStopLine } from "@/lib/sms/appointment-sms-copy";

// HON-93 (Sam, 6 Dec; Privacy addendum B.2): the top of every page a studio's text links to (/manage, /intake, /invitation). The texts are
// the studio's, so the page names the studio, as the SAME string the texts carry (lib/sms/studio-display-name.ts), says what the page is
// and how to stop texts (the exact enforced scope, from lib/sms/appointment-sms-copy.ts). Hone is never named as the sender here. Rendered only for a token that resolved.
const PURPOSE: Record<"appointment" | "intake" | "invitation" | "consent", (studio: string) => string> = {
  appointment: (s) => `Your appointment with ${s}`,
  intake: (s) => `Your intake form for ${s}`,
  invitation: (s) => `Your waitlist invitation from ${s}`,
  consent: (s) => `Text messages from ${s}`,
};

export function StudioLinkHeader({ studioName, purpose }: { studioName: string; purpose: keyof typeof PURPOSE }) {
  return (
    <header data-testid="studio-link-header" className="flex flex-col gap-1 border-b border-[#E5E2D9] pb-4">
      <h2 className="text-[20px] font-semibold leading-tight text-[#0A0A0A]">{studioName}</h2>
      <p className="text-[15px] text-[#0A0A0A]">{PURPOSE[purpose](studioName)}</p>
      <p className="text-[13px] text-[#6B6B6B]">{studioLinkStopLine(studioName)}</p>
    </header>
  );
}
