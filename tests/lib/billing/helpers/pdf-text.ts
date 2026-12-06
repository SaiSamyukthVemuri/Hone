import { inflateSync } from "node:zlib";

type PdfItem = { str: string; width?: number; transform: number[] };
type PdfPage = { getTextContent(): Promise<{ items: PdfItem[] }> };
type PdfDoc = { numPages: number; getPage(n: number): Promise<PdfPage> };

async function load(bytes: Uint8Array | Buffer): Promise<PdfDoc> {
  const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as {
    getDocument(o: { data: Uint8Array }): { promise: Promise<PdfDoc> };
  };
  return await pdfjs.getDocument({ data: new Uint8Array(bytes) }).promise;
}

export async function extractPdfText(bytes: Uint8Array | Buffer): Promise<string> {
  const doc = await load(bytes);
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const content = await (await doc.getPage(i)).getTextContent();
    out.push(content.items.map((it) => it.str).join("\n"));
  }
  return out.join("\n");
}

export async function pdfPageCount(bytes: Uint8Array | Buffer): Promise<number> {
  return (await load(bytes)).numPages;
}

export async function pdfTextRuns(
  bytes: Uint8Array | Buffer,
): Promise<Array<{ str: string; x: number; y: number; width: number; size: number }>> {
  const doc = await load(bytes);
  const runs: Array<{ str: string; x: number; y: number; width: number; size: number }> = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const content = await (await doc.getPage(i)).getTextContent();
    for (const it of content.items) {
      if (!it.str.trim()) continue;
      runs.push({
        str: it.str,
        x: it.transform[4] ?? 0,
        y: it.transform[5] ?? 0,
        width: it.width ?? 0,
        size: Math.abs(it.transform[0] ?? 0),
      });
    }
  }
  return runs;
}

export function pdfMappedCodePoints(bytes: Uint8Array | Buffer): Set<number> {
  const buf = Buffer.from(bytes);
  let cmaps = "";
  let i = 0;
  for (;;) {
    const s = buf.indexOf("stream", i);
    if (s < 0) break;
    const e = buf.indexOf("endstream", s);
    if (e < 0) break;
    let a = s + "stream".length;
    if (buf[a] === 0x0d) a += 1;
    if (buf[a] === 0x0a) a += 1;
    try {
      const decoded = inflateSync(buf.subarray(a, e)).toString("latin1");
      if (decoded.includes("beginbfchar") || decoded.includes("beginbfrange")) {
        cmaps += decoded;
      }
    } catch {
      /* not a Flate stream */
    }
    i = e + "endstream".length;
  }
  const out = new Set<number>();
  for (const m of cmaps.matchAll(/<([0-9A-Fa-f]{4,})>\s*<([0-9A-Fa-f]{4,})>/g)) {
    const dst = m[2]!;
    for (let k = 0; k + 4 <= dst.length; k += 4) {
      out.add(parseInt(dst.slice(k, k + 4), 16));
    }
  }
  return out;
}
