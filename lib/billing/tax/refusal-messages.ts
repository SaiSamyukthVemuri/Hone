export const TAX_TIMEZONE_MISSING_MESSAGE =
  "Set your studio's time zone in Settings → Booking window before charging; tax can't be worked out without it.";
export const TAX_UNAVAILABLE_MESSAGE =
  "Tax for this visit can't be worked out, so nothing was recorded. Ask the studio owner to check that the visit has a service and that the service has a tax choice in Settings → Payments → Taxes.";
export const TAX_NOT_IN_FORCE_MESSAGE =
  "The tax selected for this visit's service was not in force on the visit date, so payment can't be taken yet. In Settings → Payments → Taxes, select the tax that applied that day for this service (if it has ended, add it again with its old rate and start date), take the payment, then switch back. If this visit is not taxed, select Not taxed, take the payment, then switch back.";
export const TAX_REPLACED_MESSAGE =
  "The tax selected for this visit's service ended before the visit, and a newer tax was in force that day, so payment can't be taken yet. In Settings → Payments → Taxes, select the newer tax for this service, then take the payment. If this service is no longer taxed, take payment for its earlier visits first, then select Not taxed.";
export const TAX_HIDDEN_SERVICE_HINT = " This service is hidden from booking, so choose Show in booking in Settings → Services first.";
export const TAX_ARCHIVED_STAFF_SERVICE_HINT = " Restore the archived service for staff in Settings → Services first.";
// Constraint: no price reduction on a taxed bill until tax reversal exists (tracked in Linear, HON-236).
export const TAX_REDUCTION_UNSUPPORTED_MESSAGE =
  "This bill has tax recorded, so its price can't be reduced yet. Nothing was changed. To give money back without changing the price, choose a refund of the payment instead.";
