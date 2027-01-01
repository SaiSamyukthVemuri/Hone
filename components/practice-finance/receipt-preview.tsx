"use client";

import { useCallback } from "react";

export function ReceiptPreview({ file, className }: { file: File; className: string }) {
  const attach = useCallback((image: HTMLImageElement | null) => {
    if (!image) return;
    const url = URL.createObjectURL(file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // eslint-disable-next-line @next/next/no-img-element -- local object URL preview of the owner's own upload
  return <img ref={attach} alt="The receipt you added" className={className} />;
}
