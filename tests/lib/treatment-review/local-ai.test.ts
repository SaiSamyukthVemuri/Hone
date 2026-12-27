import { afterEach, expect, it, vi } from "vitest";
import { localJson } from "@/lib/treatment-review/local-ai";

function setup(reply = '{"selection":[1]}') {
  const destroy = vi.fn();
  const prompt = vi.fn().mockResolvedValue(reply);
  const create = vi.fn().mockResolvedValue({ prompt, destroy });
  const availability = vi.fn().mockResolvedValue("available");
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("LanguageModel", { availability, create });
  vi.stubGlobal("fetch", vi.fn());
  return { prompt, destroy, create, availability };
}
afterEach(() => vi.unstubAllGlobals());
it("uses a fresh on-device session for each text or image prompt", async () => {
  const { create, destroy, prompt } = setup();
  const signal = new AbortController().signal;
  const image = new Blob(["image"]);
  await expect(localJson("select", "data", signal)).resolves.toEqual({ selection: [1] });
  await localJson("extract", "fields", signal, image);
  expect(create).toHaveBeenCalledTimes(2);
  expect(prompt.mock.calls[1][0][0].content[1]).toEqual({ type: "image", value: image });
  expect(destroy).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();
});
it("does not route unsupported devices to a network service", async () => {
  const { create, availability } = setup();
  availability.mockResolvedValue("unavailable");
  await expect(localJson("x", "sample", new AbortController().signal)).rejects.toThrow();
  expect(create).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});
it("rejects cancelled results and releases the model", async () => {
  const { destroy, prompt } = setup();
  const abort = new AbortController();
  prompt.mockImplementation(async () => { abort.abort(); return "{}"; });
  await expect(localJson("x", "sample", abort.signal)).rejects.toThrow();
  expect(destroy).toHaveBeenCalledOnce();
});
it.each(["private input", "x".repeat(8200)])("discards invalid replies", async reply => {
  const { destroy } = setup(reply);
  await expect(localJson("x", "sample", new AbortController().signal)).rejects.toThrow(/on-device response/);
  expect(destroy).toHaveBeenCalledOnce();
});
