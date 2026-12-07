import "server-only";

export const CARD_AUTHORIZATION_DRAFT_V1_TITLE = "Card on file authorization";

export const CARD_AUTHORIZATION_DRAFT_V1_BODY = `Card on file authorization

By signing below, I am giving this studio permission to keep my payment card on file and to charge that card for treatment, late cancellations, and missed appointments under the terms below.

1. Card on file

I authorize this studio to save my payment card securely on file. The card is stored through Stripe, the studio's payment processor. The studio and Hone do not store my full card number or security code; only the brand, last four digits, and expiry date are kept for reference. I can replace this card or ask the studio to remove it at any time.

2. Charges for completed sessions

I authorize this studio to charge my saved card for treatment after a completed appointment or session. The amount is confirmed by the practitioner based on the actual treatment that was delivered. The charge may happen after the appointment ends, without my card being entered again at that moment (an off-session charge). I will receive a receipt by email after a charge succeeds.

3. Late cancellation fees

I have read this studio's cancellation policy. If I cancel inside the window described in that policy, I authorize the studio to charge my saved card the cancellation fee described in the policy. The studio will follow the policy that was in effect when I booked the appointment.

4. No-show fees

If I do not attend a scheduled appointment, I authorize the studio to charge my saved card the no-show fee described in this studio's no-show policy.

5. Receipts, refunds, and disputes

Each successful charge generates a receipt. If I have a question about a charge, I will contact the studio first. Refunds are handled according to the studio's refund policy. Card-issuer disputes (chargebacks) remain my right; signing this authorization does not waive my dispute rights with my card issuer.

6. Payment processing and privacy

Card details are processed by Stripe, a PCI-compliant payment processor. Hone and the studio do not store my full card number or security code. The studio retains transaction records (date, amount, last four digits, reason for the charge) for accounting, dispute response, and audit purposes. The studio handles my information according to its privacy policy.

7. Scope and revocation

This authorization applies to the card I save with this studio under this signature. It applies until: (a) I replace the card with a different one and the studio confirms the replacement on file, (b) I ask the studio to remove the card from file, or (c) I revoke this authorization in writing to the studio.

By signing, I confirm that I have read and agree to the above. I confirm that I am the cardholder or am authorized to use this card.`;

export const CARD_AUTHORIZATION_DRAFT_V1_BODY_LENGTH =
  CARD_AUTHORIZATION_DRAFT_V1_BODY.length;
