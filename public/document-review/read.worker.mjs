import { checkedLine } from "./handwriting.mjs";

const base = "/document-review/v1/";
function local(path, init) {
  const url = new URL(path, self.location.origin);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(base) || url.search || url.hash) {
    throw new Error("Unexpected asset");
  }
  return fetch(url, { ...init, method: "GET", body: undefined, credentials: "same-origin", redirect: "error", referrerPolicy: "no-referrer" });
}
async function bytes(name) {
  const response = await local(base + name);
  if (!response.ok) throw new Error("Missing asset");
  return response.arrayBuffer();
}

async function printText(image, singleLine) {
  const { default: create } = await import("./v1/tesseract.mjs");
  const engine = await create({ wasmBinary: await bytes("tesseract.wasm"), printErr() {}, print() {} });
  engine.FS.writeFile("eng.traineddata", new Uint8Array(await bytes("eng.traineddata")));
  const api = new engine.TessBaseAPI();
  const pixels = engine._malloc(image.data.length);
  try {
    if (!pixels || api.Init(null, "eng", 1) !== 0) throw new Error("Reader unavailable");
    engine.HEAPU8.set(image.data, pixels);
    function read(mode) {
      api.SetPageSegMode(mode);
      api.SetImage(pixels, image.width, image.height, 4, image.width * 4);
      api.SetSourceResolution(300);
      const text = api.GetUTF8Text().trim();
      return { text, score: api.MeanTextConf() };
    }
    if (!singleLine) return read(6).text;
    return [read(7), read(8)];
  } finally {
    api.End();
    engine.destroy(api);
    engine._free(pixels);
  }
}

async function handwriting(image) {
  const { env, pipeline, RawImage } = await import("./v1/transformers.min.js");
  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = base;
  env.fetch = local;
  env.useBrowserCache = false;
  env.useWasmCache = false;
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.wasmPaths = new URL("./v1/", import.meta.url).href;
  env.backends.onnx.wasm.wasmBinary = await bytes("ort-wasm-simd-threaded.asyncify.wasm");
  const read = await pipeline("image-to-text", "Xenova/trocr-small-handwritten", {
    device: "wasm", dtype: "q8", local_files_only: true,
    session_options: { enableCpuMemArena: false, enableMemPattern: false, graphOptimizationLevel: "basic" },
  });
  const line = new RawImage(image.data, image.width, image.height, 4).rgb();
  const [result] = await read(line, { max_new_tokens: 40, do_sample: false });
  return result.generated_text.trim();
}

self.onmessage = async ({ data }) => {
  self.onmessage = null;
  try {
    const { image, handwritten } = data;
    if (!(image instanceof ImageData) || image.width * image.height > 4000000) throw new Error("Invalid image");
    const readings = await printText(image, handwritten);
    const text = handwritten ? await checkedLine(readings, () => handwriting(image)) : readings;
    self.postMessage({ text });
  } catch {
    self.postMessage({ failed: true });
  }
};
