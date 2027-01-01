import "server-only";
import sharp from "sharp";

export async function encodeProfileImage(file: File) {
  if (file.size === 0 || file.size > 8 * 1024 * 1024) return null;
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const header = bytes.subarray(0, 12).toString("hex");
    if (!/^(ffd8ff|89504e470d0a1a0a|52494646.{8}57454250)/.test(header)) return null;
    const image = sharp(bytes, { limitInputPixels: 40_000_000, failOn: "error" });
    const meta = await image.metadata();
    if (!meta.format || !["png","jpeg","webp"].includes(meta.format) || (meta.pages ?? 1) > 1) return null;
    const output = await image.rotate().resize(384, 384, { fit: "cover" }).webp({ quality: 84 }).toBuffer();
    return output.length <= 524288 ? output : null;
  } catch {
    return null;
  }
}
