import type { SoundPreferences } from "./preferences";
import { soundEventFor, type SoundId } from "./registry";

export function soundForNotifications(preferences: SoundPreferences, types: readonly string[]): SoundId | null {
  if (!preferences.on) return null;
  const events = types.map(soundEventFor).filter((event) => preferences.events[event].on);
  const event = events.find((e) => e !== "notification") ?? events[0];
  return event ? preferences.events[event].sound : null;
}
