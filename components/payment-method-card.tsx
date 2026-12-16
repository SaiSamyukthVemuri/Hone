import type { ActiveCardSummary } from "@/lib/payment-methods/queries";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PROFILE_SIDE_PANEL } from "@/components/profile-panel";
import { cx } from "@/components/ui/control-base";

export function PaymentMethodCard({
  clientName,
  activeCard,
  authorizationSignedAt,
  cardAuthorizationTemplateExists,
  cardAuthorizationSigned,
  cardAuthorizationOutOfDate,
  cardSetupBlockedByEnvironment = false,
}: {
  clientName: string;
  activeCard: ActiveCardSummary | null;
  authorizationSignedAt: string | null;
  cardAuthorizationTemplateExists: boolean;
  cardAuthorizationSigned: boolean;
  cardAuthorizationOutOfDate: boolean;
  cardSetupBlockedByEnvironment?: boolean;
}) {
  return (
    <section data-testid="payment-method-card" className={cx(PROFILE_SIDE_PANEL, "flex flex-col gap-3")}>
      <div>
        <h2 className="text-[15px] font-semibold tracking-tight text-fg">
          Payment method
        </h2>
        <p className="mt-0.5 text-xs leading-snug text-fg-muted">
          Saved card and card authorization
        </p>
      </div>

      {activeCard != null ? (
        <>
          <ActiveCardBlock
            activeCard={activeCard}
            authorizationSignedAt={authorizationSignedAt}
          />
          {cardAuthorizationOutOfDate && <AuthorizationOutOfDateWarning />}
        </>
      ) : !cardAuthorizationTemplateExists ? (
        <NoTemplateBlock />
      ) : !cardAuthorizationSigned ? (
        <AuthorizationNotSignedBlock cardSetupBlockedByEnvironment={cardSetupBlockedByEnvironment} />
      ) : cardAuthorizationOutOfDate ? (
        <AuthorizationOutOfDateBlock />
      ) : (
        <AuthorizedButNoCardBlock cardSetupBlockedByEnvironment={cardSetupBlockedByEnvironment} />
      )}
      <p className="min-w-0 [overflow-wrap:anywhere] text-xs text-fg-muted">
        Card on file for {clientName}. Managed by the client in the
        secure portal.
      </p>
    </section>
  );
}

function ActiveCardBlock({
  activeCard,
  authorizationSignedAt,
}: {
  activeCard: ActiveCardSummary;
  authorizationSignedAt: string | null;
}) {
  return (
    <div data-testid="payment-method-active-card" className="flex items-start gap-2.5">
      <svg aria-hidden viewBox="0 0 24 24" className="mt-0.5 size-5 shrink-0 fill-none stroke-current text-fg [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.65]">
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M2 10h20M6 15h4" />
      </svg>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-fg">
          Card on file: {activeCard.brand} ending in {activeCard.last4},
          expires {String(activeCard.expMonth).padStart(2, "0")}/
          {activeCard.expYear}
        </p>
        {authorizationSignedAt && (
          <p className="text-[11px] text-fg-muted">
            Authorization signed{" "}
            <FormattedDateTime iso={authorizationSignedAt} />
          </p>
        )}
      </div>
    </div>
  );
}

function NoTemplateBlock() {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
      <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
        Card authorization template not configured
      </p>
      <p className="text-xs text-amber-900 dark:text-amber-200">
        Activate a card authorization consent template in Settings before
        clients can add a card on file. Online card setup uses Stripe
        SetupIntent; no charge is made when a card is added.
      </p>
    </div>
  );
}

function AuthorizationNotSignedBlock({
  cardSetupBlockedByEnvironment,
}: {
  cardSetupBlockedByEnvironment: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
      <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
        Card authorization not signed
      </p>
      <p className="text-xs text-amber-900 dark:text-amber-200">
        This client cannot add a card on file yet because they have not
        signed the card authorization form. Ask the client to open
        their portal and complete Card authorization under Needs you.
        {cardSetupBlockedByEnvironment
          ? " Note: online card setup is currently unavailable in this environment (payment form configuration), so the Add card option will not appear until that is resolved."
          : " Once signed, the Add card option appears in their portal once the studio's payment setup is complete."}{" "}
        No charge is made when a card is added.
      </p>
    </div>
  );
}

function AuthorizedButNoCardBlock({
  cardSetupBlockedByEnvironment,
}: {
  cardSetupBlockedByEnvironment: boolean;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-neutral-200 bg-neutral-50 p-3 dark:border-neutral-700 dark:bg-neutral-900">
      <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
        Card authorization signed, but no card is on file yet.
      </p>
      <p className="text-xs text-neutral-600 dark:text-neutral-400">
        {cardSetupBlockedByEnvironment
          ? "Online card setup is currently unavailable in this environment (payment form configuration); the Add card option will not appear until that is resolved."
          : "Ask the client to open the portal and add a card."}{" "}
        No charge is made when a card is added.
      </p>
    </div>
  );
}

function AuthorizationOutOfDateBlock() {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
      <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
        Card authorization on file is out of date
      </p>
      <p className="text-xs text-amber-900 dark:text-amber-200">
        The client signed an older version of the card authorization.
        The studio updated the wording since then. Ask the client to
        open their portal and sign the updated card authorization.
        Until they do, the Add card option will not appear and no
        manual fee can be prepared. No charge is made when they
        re-sign.
      </p>
    </div>
  );
}

function AuthorizationOutOfDateWarning() {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
      <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
        Authorization needs re-signing
      </p>
      <p className="text-xs text-amber-900 dark:text-amber-200">
        The studio updated the card authorization wording since this
        client signed it. The card on file is preserved, but new
        live charges and Replace card are blocked until the client
        signs the updated authorization in their portal.
      </p>
    </div>
  );
}
