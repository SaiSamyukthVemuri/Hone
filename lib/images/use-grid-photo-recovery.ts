"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { currentGridPhoto, initialGridPhoto, type GridPhotoState } from "./grid-photo-recovery";
import { createRemintController, oncePerErrorEvent, type RemintController } from "./remint-controller";
import { fetchSignedImageUrl } from "./remint-request";

export function useGridPhotoRecovery(input: {
  previewUrl: string | null;
  thumbUrl: string | null;
  clientId: string;
  imageId: string;
}) {
  const { previewUrl, thumbUrl, clientId, imageId } = input;
  const [storedState, setState] = useState<GridPhotoState>(() => initialGridPhoto({ previewUrl, thumbUrl }));
  const state = currentGridPhoto(storedState, { previewUrl, thumbUrl });
  const imgRef = useRef<HTMLImageElement | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  const key = `${clientId}\n${imageId}\n${previewUrl ?? ""}\n${thumbUrl ?? ""}`;
  const ctl = useRef<{ key: string; c: RemintController } | null>(null);
  if (!ctl.current || ctl.current.key !== key) {
    ctl.current?.c.dispose();
    ctl.current = {
      key,
      c: createRemintController({
        urls: { previewUrl, thumbUrl },
        request: (variant, signal) => fetchSignedImageUrl({ clientId, imageId, variant, signal }),
        read: () => stateRef.current,
        write: (next) => {
          stateRef.current = next;
          setState(next);
        },
      }),
    };
  }
  const controller = ctl.current.c;

  useEffect(() => {
    controller.activate();
    return () => controller.dispose();
  }, [controller]);

  const handleError = useMemo(() => oncePerErrorEvent(() => controller.onImageError()), [controller]);

  useEffect(() => {
    const el = imgRef.current;
    if (!el || !el.getAttribute("src")) return;
    if (el.complete && el.naturalWidth === 0) {
      handleError();
      return;
    }
    const onNativeError = (e: Event) => handleError(e);
    el.addEventListener("error", onNativeError);
    return () => el.removeEventListener("error", onNativeError);
  }, [state.src, handleError]);

  useEffect(() => {
    if (!state.pending) controller.settle();
  }, [state.pending, controller]);

  return { state, imgRef, onError: handleError };
}
