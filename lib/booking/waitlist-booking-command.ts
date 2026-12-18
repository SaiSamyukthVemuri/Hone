export function waitlistBookingCommandEnabled(): boolean {
  return process.env.WAITLIST_BOOKING_COMMAND === "1";
}
