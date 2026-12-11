export const TAX_TIMEZONE_MISSING_MESSAGE =
  "Set your studio's time zone in Settings → Booking window before charging; tax can't be worked out without it.";
export const TAX_UNAVAILABLE_MESSAGE =
  "Tax for this visit can't be worked out, so nothing was recorded. Ask the studio owner to check that the visit has a service and that the service has a tax choice in Settings → Payment setup.";
// 0446 refuses a price reduction on a bill with tax recorded until tax reversal on refunds exists (tracked in Linear, HON-236).
export const TAX_REDUCTION_UNSUPPORTED_MESSAGE =
  "This bill has tax recorded, so its price can't be reduced yet. Nothing was changed. To give money back without changing the price, choose a refund of the payment instead.";
