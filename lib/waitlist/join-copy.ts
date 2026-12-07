export const WAITLIST_CONTACT_PROMISE =
  "We'll contact you when consultation times that match your availability become available.";

export const NOT_A_RESERVATION =
  "Joining the waitlist does not reserve an appointment.";

export const JOIN_HEADING = "Join the new-client waitlist";

export const JOIN_INTRO =
  "Tell us what you'd like treated and when you can usually come in. We use both to match you to a consultation time.";

export const AREAS_LEGEND = "What would you like treated?";
export const AREAS_HELP =
  "Choose all that apply. You can talk through the details at your consultation.";

export const AVAILABILITY_LEGEND = "When are you generally available?";
export const AVAILABILITY_HELP =
  "A general answer is enough. We'll confirm exact times when we contact you.";

export const JOINED_HEADING = "You're on the waitlist.";

export const COMPLETE_HEADING = "Complete your waitlist details";

export const COMPLETE_INTRO =
  "We've added a couple of questions so we can match you to the right consultation time. Your place on the waitlist doesn't change.";

export const COMPLETE_POSITION_UNCHANGED =
  "Answering these does not move you up or down the waitlist.";

export const COMPLETE_SUBMIT = "Save my details";
export const COMPLETE_DONE_HEADING = "Your details are saved.";

export const INVITE_BLOCKED_INCOMPLETE =
  "This person joined before we asked for treatment areas and availability. They keep their place in the queue, and can be invited once those details are complete.";

export const MOBILE_ON_FILE_NOTE =
  "Contact the studio if this number needs to change.";

export const MOBILE_CANDIDATE_NOTE =
  "Check this is your own mobile number. If you agree to texts, they'll go to this number.";

export const MOBILE_ON_FILE_UNUSABLE =
  "We can't use the mobile number on file, and it can't be changed from this page. Your details can't be completed yet. Please contact the studio.";

export function joinCollectionNotice(collectsSmsConsent: boolean): string {
  const fields = collectsSmsConsent
    ? "your name, email, mobile number, treatment areas, availability, and whether you agreed to text messages"
    : "your name, email, mobile number, treatment areas, and availability";
  return `use the details you enter here — ${fields} — to manage this waitlist and contact you about availability.`;
}

export const JOIN_COLLECTION_NOTICE = joinCollectionNotice(true);

export const PRIVACY_POLICY_PATH = "/privacy";
