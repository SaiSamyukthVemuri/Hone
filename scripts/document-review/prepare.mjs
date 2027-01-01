import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const root = fileURLToPath(new URL("../../", import.meta.url));
const destination = join(root, "public/document-review/v1");
const manifest = JSON.parse(readFileSync(new URL("./model.json", import.meta.url), "utf8"));
const stage = mkdtempSync(join(root, ".stage-scan-"));
const cache = process.argv[2] || join(stage, "archives");
mkdirSync(cache, { recursive: true });

function verified(url, hash) {
  const file = join(cache, hash);
  if (!existsSync(file)) {
    execFileSync("curl", ["--proto", "=https", "--location", "--fail", "--silent", "--show-error",
      "--max-time", "180", "--retry", "2", "-o", file, url]);
  }
  if (createHash("sha256").update(readFileSync(file)).digest("hex") !== hash) {
    throw new Error("Unexpected distribution checksum for " + url);
  }
  return file;
}
function archive(path, hash) {
  const tar = verified("https://registry.npmjs.org/" + path, hash);
  return file => execFileSync("tar", ["-xOzf", tar, "package/" + file], { maxBuffer: 48 * 1024 * 1024 });
}
function write(name, data) {
  const file = join(stage, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
}
try {
  const tess = archive("tesseract.js-core/-/tesseract.js-core-6.0.0.tgz",
    "197b53b6bc42b7270c99b079e438992096d71a2b9b8237c6349491bd22fbd5a0");
  write("tesseract.mjs", tess("tesseract-core-lstm.js").toString() + "\nexport default TesseractCore;\n");
  write("tesseract.wasm", tess("tesseract-core-lstm.wasm"));
  write("Tesseract.txt", tess("LICENSE"));
  const eng = archive("@tesseract.js-data/eng/-/eng-1.0.0.tgz",
    "c9bddf2e2f0a214ac7918f3f4a3caf45e09ce8674fe26662ae7787ac8927f7bb");
  write("eng.traineddata", gunzipSync(eng("4.0.0_best_int/eng.traineddata.gz")));
  const hf = archive("@huggingface/transformers/-/transformers-4.4.0.tgz",
    "e5c55d4f27080811827a54b159fbd3b31666c4fc67cd008ea7d3bf446e6cca45");
  write("transformers.min.js", hf("dist/transformers.min.js"));
  write("Apache-2.0.txt", hf("LICENSE"));
  const ort = archive("onnxruntime-web/-/onnxruntime-web-1.31.1.tgz",
    "bdccdb9fbb9ab537247c0c734e9b1d2b1b338b4f2a09faa58f0dc1cfa27c312c");
  for (const ext of ["wasm", "mjs"]) {
    const file = "ort-wasm-simd-threaded.asyncify." + ext;
    write(file, ort("dist/" + file));
  }
  write("ONNX-Runtime.txt", readFileSync(verified("https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/LICENSE",
    "2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c")));
  const id = "Xenova/trocr-small-handwritten";
  for (const [file, hash] of Object.entries(manifest.files)) {
    write(join(id, file), readFileSync(verified("https://huggingface.co/" + id + "/resolve/" + manifest.revision + "/" + file, hash)));
  }
  write("NOTICE.txt", [
    "Transformers.js 4.4.0, Tesseract.js Core 6.0.0 and English tessdata (Apache-2.0).",
    "ONNX Runtime Web 1.31.1 (Microsoft), MIT.",
    id + " at " + manifest.revision + ", ONNX conversion of Microsoft TrOCR (MIT).",
  ].join("\n") + "\n");
  if (!process.argv[2]) rmSync(cache, { recursive: true });
  const old = stage + "-old";
  if (existsSync(destination)) renameSync(destination, old);
  try { renameSync(stage, destination); }
  catch (error) {
    if (existsSync(old)) renameSync(old, destination);
    throw error;
  }
  rmSync(old, { recursive: true, force: true });
  console.log("Verified OCR runtime, English text data and TrOCR model installed locally.");
} finally {
  rmSync(stage, { recursive: true, force: true });
}
