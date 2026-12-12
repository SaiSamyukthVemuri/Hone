import { studioLinkStopLine } from "@/lib/sms/appointment-sms-copy";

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
