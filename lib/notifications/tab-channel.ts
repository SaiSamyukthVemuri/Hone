// Constraint: Browser tab sync is optional. Only the server decides whether a save succeeded.
export function openTabChannel(name: string): BroadcastChannel | null {
  try {
    return typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(name);
  } catch {
    return null;
  }
}

export function broadcastSaved(channel: BroadcastChannel | null, value: unknown) {
  try {
    channel?.postMessage(value);
  } catch {
    // Constraint: The channel can close while a write is in flight.
  }
}

export function closeTabChannel(channel: BroadcastChannel | null) {
  if (!channel) return;
  channel.onmessage = null;
  try {
    channel.close();
  } catch {
    // Constraint: A failed close must not interrupt the rest of effect cleanup.
  }
}
