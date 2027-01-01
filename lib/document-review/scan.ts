const invalidImage = "Choose a JPG or PNG up to 8 MB and 16 megapixels.";
const unavailable = "The reader couldn’t finish. Try a clearer crop or type the text below.";

export function imageSize(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function check(width: number, height: number) {
    if (width < 12 || height < 12 || Math.max(width, height) > 8192 || width * height > 16_000_000) {
      throw new Error(invalidImage);
    }
    return { width, height };
  }
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a &&
      view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452) {
    return check(view.getUint32(16), view.getUint32(20));
  }
  if (bytes[0] === 255 && bytes[1] === 216) {
    let at = 2;
    while (at + 9 < bytes.length && bytes[at] === 255) {
      const marker = bytes[at + 1];
      const length = view.getUint16(at + 2);
      if (marker === 218 || length < 2 || at + 2 + length > bytes.length) break;
      if (marker === 192 || marker === 194) {
        if (length < 8) break;
        return check(view.getUint16(at + 7), view.getUint16(at + 5));
      }
      at += length + 2;
    }
  }
  throw new Error(invalidImage);
}

export async function prepareImage(file: File, canvas: HTMLCanvasElement, signal: AbortSignal) {
  if (file.size > 8_388_608 || !file.size) throw new Error(invalidImage);
  imageSize(new Uint8Array(await file.arrayBuffer()));
  signal.throwIfAborted();
  const bitmap = await createImageBitmap(file);
  try {
    signal.throwIfAborted();
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
    canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error(unavailable);
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  } finally {
    bitmap.close();
  }
}

let current: Worker | undefined;
export function scan(image: ImageData, handwritten: boolean, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted || current) return reject(new Error("Reader busy. Try again in a moment."));
    const worker = new Worker("/document-review/read.worker.mjs", { type: "module" });
    current = worker;
    const timer = setTimeout(stop, 90000);
    function finish() {
      worker.terminate();
      if (current === worker) current = undefined;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
    function stop() {
      finish();
      reject(new Error(unavailable));
    }
    signal.addEventListener("abort", stop, { once: true });
    worker.onerror = stop;
    worker.onmessageerror = stop;
    worker.onmessage = ({ data }) => {
      const text = data?.text;
      if (handwritten && text === "") {
        finish();
        resolve("");
        return;
      }
      if (typeof text !== "string" || !text.trim() || text.length > 24000) return stop();
      finish();
      resolve(text.trim());
    };
    try {
      worker.postMessage({ image, handwritten }, [image.data.buffer]);
    } catch {
      stop();
    }
  });
}
