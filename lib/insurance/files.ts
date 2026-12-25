export const INSURANCE_BUCKET = "insurance-documents";
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const FILE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif", "application/pdf"] as const;
export const LINK_SECONDS = 60;

export function fileProblem(file: { size: number; type: string }): string | null {
  if (file.size === 0) return "This file is empty. Choose another one.";
  if (file.size > MAX_FILE_BYTES) return "This file is larger than 10 MB. Choose a smaller one.";
  if (!(FILE_TYPES as readonly string[]).includes(file.type)) return "Use a PDF or a photo (JPEG, PNG, WebP or HEIC).";
  return null;
}
