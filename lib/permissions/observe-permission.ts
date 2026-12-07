import { after } from "next/server";
import { safeLog } from "@/lib/logging/safe-log";

export type ObservedPermission =
  | { readonly key: "appt.book"; readonly practitionerId: string }
  | { readonly key: "appt.move"; readonly appointmentId: string }
  | { readonly key: "appt.reassign" };

export const OBSERVED_KEY_CONTEXT = {
  "appt.book": "practitioner",
  "appt.move": "appointment",
  "appt.reassign": null,
} as const satisfies Record<ObservedPermission["key"], "practitioner" | "appointment" | null>;

type RpcResult = PromiseLike<{ data: unknown; error: unknown }>;
export type ObserveDb = {
  rpc: (fn: "has_studio_permission", args: Record<string, unknown>) => RpcResult;
};

export type ObserveOutcome = "would_deny" | "unreadable" | "engine_absent";

export const OBSERVE_TIMEOUT_MS = 1500;

export function isEngineAbsent(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  const text = typeof message === "string" ? message : "";
  if (code === "PGRST202") return true;
  if (code === "42883") return /has_studio_permission/i.test(text);
  return /could not find the function public\.has_studio_permission/i.test(text);
}

let absentLogged = false;
export function resetEngineAbsentNotice(): void {
  absentLogged = false;
}

function record(outcome: ObserveOutcome, key: string, actorRole: string): void {
  if (outcome === "engine_absent") {
    if (absentLogged) return;
    absentLogged = true;
  }
  try {
    safeLog.warn(JSON.stringify({ event: "permission_observe", outcome, key, actorRole, timestamp: new Date().toISOString() }));
  } catch {
    // Observing must never change what the caller gets.
  }
}

function contextArgs(ask: ObservedPermission): { p_appointment: string | null; p_practitioner: string | null } {
  switch (ask.key) {
    case "appt.book":
      return { p_appointment: null, p_practitioner: ask.practitionerId };
    case "appt.move":
      return { p_appointment: ask.appointmentId, p_practitioner: null };
    case "appt.reassign":
      return { p_appointment: null, p_practitioner: null };
  }
}

export function observePermission(db: ObserveDb | (() => Promise<ObserveDb>), studioId: string, actorRole: string, ask: ObservedPermission): void {
  const task = observePermissionNow(db, studioId, actorRole, ask).catch(() => {});
  try {
    after(task);
  } catch {
    // Out of request scope (or after() unavailable): the read is already running, unawaited.
  }
}

export async function observePermissionNow(db: ObserveDb | (() => Promise<ObserveDb>), studioId: string, actorRole: string, ask: ObservedPermission): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const args = { p_studio: studioId, p_key: ask.key, p_client: null, ...contextArgs(ask) };
    const call = Promise.resolve(typeof db === "function" ? db().then((client) => client.rpc("has_studio_permission", args)) : db.rpc("has_studio_permission", args));
    const timeout = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), OBSERVE_TIMEOUT_MS);
    });
    const raced = await Promise.race([call, timeout]);
    if (raced === "timeout") return record("unreadable", ask.key, actorRole);
    const { data, error } = raced;
    if (error) return record(isEngineAbsent(error) ? "engine_absent" : "unreadable", ask.key, actorRole);
    if (data === true) return;
    record(data === false ? "would_deny" : "unreadable", ask.key, actorRole);
  } catch (e) {
    record(isEngineAbsent(e) ? "engine_absent" : "unreadable", ask.key, actorRole);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
