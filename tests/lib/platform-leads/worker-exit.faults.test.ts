import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { expect, it, vi } from "vitest";
import { deliverPlatformLeadAlert, LEAD_ALERT_LEASE_SECONDS, recipientKey, sweepPlatformLeadAlerts } from "@/lib/platform-leads/alert-delivery";
import { fakeLeadAlertDb } from "./helpers/fake-transports";

it("[seed 3106] terminates the worker after the message commits and drains the lease on restart", async () => {
  const seed = 3106;
  const id = `alert-${seed}`;
  const to = `ops-${seed}@example.test`;
  const db = fakeLeadAlertDb();
  const worker = new Worker(new URL("./helpers/crash-worker.mjs", import.meta.url), {
    workerData: { id, to }, env: {}, execArgv: [],
  });
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 9, 12) + seed });
  try {
    db.add(id);
    const claim = once(worker, "message");
    const [{ fn, args }] = await claim;
    expect(fn).toBe("claim_platform_lead_alert");
    const freeze = once(worker, "message");
    worker.postMessage(await db.client.rpc(fn, args));
    const [request] = await freeze;
    expect(request.fn).toBe("freeze_platform_lead_alert_message");
    const committed = await db.client.rpc(request.fn, request.args);
    expect(committed.data).toMatchObject([{ result: "frozen" }]);
    expect(await worker.terminate()).toBe(1);
    expect(db.settles).toHaveLength(0);
    const row = db.alert(id);
    const send = vi.fn(async () => ({ data: { id: `msg-${seed}` }, error: null }));
    const deps = {
      admin: db.client, env: { LEAD_ALERT_RECIPIENTS: to }, appOrigin: () => "https://changed.example",
      transport: { emails: { send } },
    };
    expect(await deliverPlatformLeadAlert(id, deps)).toEqual({ result: "none" });
    expect(send).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + LEAD_ALERT_LEASE_SECONDS * 1000);
    expect(await sweepPlatformLeadAlerts(deps)).toMatchObject({ accepted: 1 });
    expect(await sweepPlatformLeadAlerts(deps)).toMatchObject({ attempted: 0, drained: true });
    expect(send).toHaveBeenCalledExactlyOnceWith(
      { ...request.args.p_message, to }, expect.objectContaining({ idempotencyKey: recipientKey(row.key, to) }),
    );
    expect(row).toMatchObject({ attempts: 2, token: null, status: "accepted", messageId: `msg-${seed}` });
    expect(db.settles).toHaveLength(1);
  } finally {
    await worker.terminate();
    vi.useRealTimers();
  }
}, 15_000);
