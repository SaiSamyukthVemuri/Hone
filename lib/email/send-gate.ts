import { AsyncLocalStorage } from "node:async_hooks";
import type { SendPacer } from "@/lib/cron/send-pacer";

// A run that sends many emails (the reminder cron) paces its own provider calls; every other caller is unpaced.
const pacedRun = new AsyncLocalStorage<SendPacer>();

export function runWithEmailPacer<T>(pacer: SendPacer, work: () => Promise<T>): Promise<T> {
  return pacedRun.run(pacer, work);
}

export async function awaitEmailSendSlot(): Promise<void> {
  await pacedRun.getStore()?.wait();
}
