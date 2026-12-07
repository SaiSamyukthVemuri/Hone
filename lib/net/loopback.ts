const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

const CONNECTION_OVERRIDES = new Set(["host", "hostaddr", "port", "service"]);

export function isLoopbackUrl(value: string): boolean {
  try {
    const url = new URL(value);
    for (const key of url.searchParams.keys()) {
      if (CONNECTION_OVERRIDES.has(key.toLowerCase())) return false;
    }
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}
