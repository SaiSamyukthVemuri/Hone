import { useState } from "react";

export function useHeldBlockVersion(propVersion: string | null): [string | null, (token: string) => void] {
  const [held, setHeld] = useState<string | null>(propVersion);
  return [held, setHeld];
}
