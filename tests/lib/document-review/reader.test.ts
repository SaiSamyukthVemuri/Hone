import { describe, expect, it, vi } from "vitest";
import { documentWorkerHeaders } from "@/lib/document-review/policy";
import { cardDraft } from "@/lib/document-review/draft";
import { reviewText } from "@/lib/document-review/check";
import { imageSize, scan } from "@/lib/document-review/scan";
import { parseImportText } from "@/lib/import/quick-import";

describe("Local reader boundaries", () => {
  it("does not alter page or worker permissions in the default build", () => {
    expect(documentWorkerHeaders(false)).toEqual([]);
    const enabled = documentWorkerHeaders(true);
    expect(enabled.map(x => x.source)).toEqual(["/document-review/read.worker.mjs"]);
    expect(enabled[0].headers[0].value).toContain("connect-src 'self'; worker-src 'none'");
  });
  it("round-trips a single confirmed card through Hone’s own import parser", () => {
    const data = { client_name: "Sam Test", treatment_area: "Chin", reaction: 'Mild, then "clear"', probe_type: "F3" };
    const tsv = cardDraft(data);
    expect(tsv).toBeTruthy();
    expect(parseImportText(tsv!).rows.map(x => x.fields)).toEqual([data]);
  });
  it("never treats embedded rows as an extra identity", () => {
    expect(cardDraft({ client_name: "Sam\nAlex" })).toBeNull();
    expect(cardDraft({ treatment_area: "Chin" })).toBeNull();
    expect(cardDraft({ client_name: "A", "email\tphone": "test" })).toBeNull();
  });
  it.each(["machine", "insurance", "receipt", "card"] as const)("rejects unreadable %s data", kind => {
    for (const text of ["   ", "Client: A\u202eB", "x".repeat(25000)]) {
      expect(reviewText(kind, text).fields).toEqual([]);
    }
  });
  it("allows bounded JPEG and PNG sizes and rejects corrupt or oversized dimensions", () => {
    const jpeg = Uint8Array.from([255,216,255,192,0,8,8,1,44,2,88,3]);
    expect(imageSize(jpeg)).toEqual({ width: 600, height: 300 });
    const png = Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,1,44,0,0,1,44]);
    expect(imageSize(png)).toEqual({ width: 300, height: 300 });
    png[16] = 1;
    for (const bytes of [png, jpeg.slice(0, 8), new Uint8Array(31)]) {
      expect(() => imageSize(bytes)).toThrow();
    }
  });
  it("ends cancelled and failed jobs, refuses concurrency and permits retry", async () => {
    const terminate = vi.fn();
    const postMessage = vi.fn();
    let send: (data: unknown) => void;
    class FakeWorker {
      onmessage?: (event: { data: unknown }) => void;
      postMessage = postMessage;
      terminate = terminate;
      constructor() { send = data => this.onmessage?.({ data }); }
    }
    vi.stubGlobal("Worker", FakeWorker);
    vi.useFakeTimers();
    try {
      const image = { data: new Uint8ClampedArray(4) } as ImageData;
      const controller = new AbortController();
      const run = () => scan(image, false, new AbortController().signal);
      const pending = scan(image, true, controller.signal);
      await expect(run()).rejects.toThrow(/busy/);
      controller.abort();
      await expect(pending).rejects.toThrow();
      const broken = run();
      send!({ text: { data: "bad" } });
      await expect(broken).rejects.toThrow();
      const timeout = run();
      vi.advanceTimersByTime(90001);
      await expect(timeout).rejects.toThrow();
      const noMatch = scan(image, true, new AbortController().signal);
      send!({ text: "" });
      expect(await noMatch).toBe("");
      const retry = run();
      send!({ text: "Chin" });
      expect(await retry).toBe("Chin");
      expect(terminate).toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
