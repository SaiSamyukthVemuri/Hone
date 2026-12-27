export const SOUNDS = {
  bloom: { name: "Bloom", src: "/sounds/Hone-Booked.mp3" },
  click: { name: "Click", src: "/sounds/Hone-Checkout.mp3" },
  knock: { name: "Knock", src: "/sounds/Hone-Check-In.mp3" },
  pop: { name: "Pop", src: "/sounds/Hone-Message.mp3" },
  chime: { name: "Chime", src: "/sounds/Hone-Attention.mp3" },
  soft_bell: { name: "Soft bell", src: "/sounds/Hone-Timer-Soft.mp3" },
  double_bell: { name: "Double bell", src: "/sounds/Hone-Timer-Clear.mp3" },
} as const;

export type SoundId = keyof typeof SOUNDS;
export const SOUND_IDS = Object.keys(SOUNDS) as SoundId[];

export const SOUND_EVENTS = {
  new_booking: { group: "Appointments", label: "New booking", sound: "bloom", ownerOnly: false },
  appointment_rescheduled: { group: "Appointments", label: "Appointment rescheduled", sound: "pop", ownerOnly: false },
  appointment_cancelled: { group: "Appointments", label: "Appointment cancelled", sound: "chime", ownerOnly: false },
  waitlist_activity: { group: "Appointments", label: "Waitlist activity", sound: "pop", ownerOnly: true },
  notification: { group: "Notifications", label: "New notification", sound: "pop", ownerOnly: false },
  checkout_complete: { group: "Payments", label: "Checkout complete", sound: "click", ownerOnly: false },
} as const satisfies Record<string, { group: string; label: string; sound: SoundId; ownerOnly: boolean }>;

export type SoundEvent = keyof typeof SOUND_EVENTS;
export const SOUND_EVENT_IDS = Object.keys(SOUND_EVENTS) as SoundEvent[];

const FROM_NOTIFICATION: Readonly<Record<string, SoundEvent>> = {
  new_booking: "new_booking",
  appointment_rescheduled: "appointment_rescheduled",
  appointment_cancelled: "appointment_cancelled",
  waitlist_offer_declined: "waitlist_activity",
  waitlist_withdrawal_requested: "waitlist_activity",
};

export function soundEventFor(notificationType: string): SoundEvent {
  return Object.hasOwn(FROM_NOTIFICATION, notificationType) ? FROM_NOTIFICATION[notificationType]! : "notification";
}

export function soundEventsFor(isOwner: boolean): SoundEvent[] {
  return SOUND_EVENT_IDS.filter((id) => isOwner || !SOUND_EVENTS[id].ownerOnly);
}
