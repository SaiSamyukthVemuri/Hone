import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import {
  joinCollectionNotice,
  PRIVACY_POLICY_PATH,
} from "@/lib/waitlist/join-copy";

const CARD_BG = "#FAFAF7";
const INK = "#0A0A0A";
const MUTED = "#6B6B6B";

export function PublicCollectionSubmit({
  studioName,
  label,
  pendingLabel,
  submitting,
  testId,
  supportingLines = [],
  error = null,
  collectsSmsConsent,
}: {
  collectsSmsConsent: boolean;
  studioName: string;
  label: string;
  pendingLabel: string;
  submitting: boolean;
  testId: string;
  supportingLines?: ReadonlyArray<string>;
  error?: string | null;
}) {
  return (
    <div className="flex flex-col gap-3" data-testid="public-collection-submit">
      <button
        type="submit"
        disabled={submitting}
        data-testid={testId}
        className={cx(
          CONTROL_MIN_TOUCH,
          FOCUS_RING,
          "w-full px-6 py-3 text-[13px] font-medium uppercase disabled:opacity-60 sm:w-auto sm:self-start",
        )}
        style={{ backgroundColor: INK, color: CARD_BG, letterSpacing: "0.1em" }}
      >
        {submitting ? pendingLabel : label}
      </button>

      {supportingLines.map((line) => (
        <p key={line} className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
          {line}
        </p>
      ))}

      <p
        className="text-[13px] leading-[1.6]"
        style={{ color: MUTED }}
        data-testid="public-collection-notice"
      >
        {studioName} and Hone {joinCollectionNotice(collectsSmsConsent)} See Hone&rsquo;s{" "}
        <a
          href={PRIVACY_POLICY_PATH}
          target="_blank"
          rel="noreferrer"
          className="underline"
          style={{ color: INK }}
          data-testid="public-collection-privacy-link"
        >
          Privacy Policy
        </a>
        .
      </p>

      {error && (
        <span role="alert" data-testid={`${testId}-error`} className="text-[13px] text-red-600">
          {error}
        </span>
      )}
    </div>
  );
}
