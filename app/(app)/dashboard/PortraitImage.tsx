"use client";

import { useState } from "react";

export function PortraitImage({ url }: { url: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- do not re-host signed photos
    <img alt="" src={url} className="absolute inset-0 size-full object-cover" width={40} height={40}
      referrerPolicy="no-referrer" onError={() => setBroken(true)} />
  );
}
