import { expect, it, vi } from "vitest";
import { DraftSaver } from "@/lib/note-drafts/draft-saver";
import { provisionStudioSmsSender } from "@/lib/sms/provisioning";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { Clock, Server } from "../lib/note-drafts/draft-saver-spec";
import { InMemoryProvisioningStore } from "../lib/sms/helpers/in-memory-provisioning-store";
import { replay, transmit, type Delivery } from "./ops-fault";

it("replays only the selected effects in order and traces no event, reply or extra field", async () => {
  const received: string[] = [];
  const handle = vi.fn(async (value: string) => value.toUpperCase());
  const schedule = [
    { event: 1, delivery: "lose-reply", extra: "private" },
    { event: 0, delivery: "drop-request" },
    { event: 1, delivery: "deliver" },
  ] as const;
  const trace = await replay(["first", "second"], schedule, handle, reply => received.push(reply));
  expect(handle.mock.calls).toEqual([["second"], ["second"]]);
  expect(received).toEqual(["SECOND"]);
  expect(trace).toEqual({
    attempts: [
      { event: 1, delivery: "lose-reply" },
      { event: 0, delivery: "drop-request" },
      { event: 1, delivery: "deliver" },
    ],
    unacknowledged: [0],
  });
  const again = await replay(["first", "second"], trace.attempts, handle);
  expect(again).toEqual(trace);
});

it.each([-1, 1, 0.1, NaN])("rejects an invalid index %s before any side effect", async event => {
  const handle = vi.fn(async () => true);
  await expect(replay(["one"], [
    { event: 0, delivery: "deliver" },
    { event, delivery: "deliver" },
  ], handle)).rejects.toThrow("Unknown event index");
  expect(handle).not.toHaveBeenCalled();
});

it("refuses an unknown delivery mode before dispatch", async () => {
  const handle = vi.fn(async () => true);
  await expect(replay([0], [{ event: 0, delivery: "unknown" as Delivery }], handle))
    .rejects.toThrow("Unknown delivery mode");
  expect(handle).not.toHaveBeenCalled();
});

it("does not disguise a failed operation as a lost reply", async () => {
  await expect(replay([0], [{ event: 0, delivery: "lose-reply" }], async () => {
    throw new Error("store refused");
  })).rejects.toThrow("store refused");
});

it.each([true, false])("reconciles sender retries after an uncertain finalize, committed %s", async committed => {
  const store = new InMemoryProvisioningStore([{ userId: "owner", studioId: "one", role: "owner" }]);
  const provider = new FakeSmsProvisioningProvider();
  store.loseFinalizeResponse = committed;
  store.failFinalizeWithoutCommitting = !committed;
  const provision = () => provisionStudioSmsSender({
    provider, store, actorUserId: "owner", studioId: "one", country: "CA",
    phoneNumber: "+14165550101", testDestination: "+14165550102",
    serviceLabel: "One", testBody: "Test",
    inboundWebhookUrl: "https://example.test/inbound",
    statusCallbackUrl: "https://example.test/status",
  });
  const first = await replay([provision], [
    { event: 0, delivery: "drop-request" },
    { event: 0, delivery: "lose-reply" },
  ], run => run());
  expect(first.unacknowledged).toEqual([0]);
  expect(store.live("one")?.status).toBe(committed ? "active" : "error");
  store.loseFinalizeResponse = false;
  store.failFinalizeWithoutCommitting = false;
  const results: string[] = [];
  const retry = await replay([provision], [
    { event: 0, delivery: "deliver" },
    { event: 0, delivery: "deliver" },
  ], run => run(), reply => results.push(reply.result));
  expect(retry.unacknowledged).toEqual([]);
  expect(results).toEqual([committed ? "already_active" : "activated", "already_active"]);
  expect(provider.calls).toMatchObject({ purchase: 1, createService: 1 });
  expect(store.rows).toHaveLength(1);
  expect(store.live("one")?.status).toBe("active");
});

it("keeps edits through a lost save reply and a dropped retry, then confirms both revisions", async () => {
  const clock = new Clock();
  const store = new Server();
  const schedule: Delivery[] = ["lose-reply", "drop-request", "deliver", "deliver"];
  let sent = 0;
  const saver = new DraftSaver({
    send: (fields, revision, generation) => transmit(schedule[sent++], () =>
      store.save(fields, revision, generation, "writer")),
    onState: () => undefined, generation: "one",
    debounceMs: 1, retryMs: [1, 2], setTimer: clock.set, clearTimer: clock.clear,
  });
  saver.change({ body: "first" });
  await clock.advance(1);
  expect(saver.snapshot().phase).toBe("error");
  expect(store.writes).toHaveLength(1);
  saver.change({ body: "second" });
  await clock.advance(1);
  expect(saver.snapshot().phase).toBe("error");
  expect(saver.unsavedWork()?.fields.body).toBe("second");
  await clock.advance(2);
  expect(sent).toBe(schedule.length);
  expect(saver.snapshot().phase).toBe("saved");
  expect(saver.currentRevision()).toBe(2);
  expect(store.writes).toHaveLength(2);
  expect(store.holds("one", { body: "second" })).toBe(true);
  expect(clock.timers).toHaveLength(0);
});
