"use client";

import { useEffect, useState } from "react";

export function ClientFault({ message }: { message: string }) {
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    setArmed(true);
  }, []);

  if (armed) {
    throw new Error(message);
  }

  return <p data-testid="client-fault-arming">arming</p>;
}
