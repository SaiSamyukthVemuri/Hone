import { createHash, randomBytes } from "crypto";

export function generateAppointmentToken(): string {
  return randomBytes(24)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function hashAppointmentToken(token: string): string {
  const digest = createHash("sha256").update(token, "utf8");
  return digest.digest("hex");
}
