export const DESK_FLAG_ENV = "HONE_RECEPTIONIST_DESK_ENABLED";

export function isDeskEnabled(): boolean {
  return process.env[DESK_FLAG_ENV] === "true";
}

export function isDeskPath(pathname: string): boolean {
  if (/%2f|%5c/i.test(pathname)) return false;
  if (pathname.split("/").includes("..")) return false;
  return pathname === "/desk" || pathname.startsWith("/desk/");
}
