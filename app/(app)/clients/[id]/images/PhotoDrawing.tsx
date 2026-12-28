import Konva from "konva/lib/Core";
import { Rect } from "konva/lib/shapes/Rect";
import { useLayoutEffect, useRef } from "react";
import type { Box } from "./PhotoMarks";

// Security: Only the transparent overlay is painted. The signed photo never enters a canvas.
export default function Marks({ boxes }: { boxes: readonly Box[] }) {
  const host = useRef<HTMLDivElement>(null);
  const layer = useRef<InstanceType<typeof Konva.Layer> | null>(null);
  useLayoutEffect(() => {
    const container = host.current!;
    const stage = new Konva.Stage({ container });
    const ink = new Konva.Layer({ listening: false });
    layer.current = ink;
    stage.add(ink);
    function resize() {
      const width = container.clientWidth;
      const height = container.clientHeight;
      stage.size({ width, height });
      ink.scale({ x: width, y: height });
    }
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();
    return () => {
      observer.disconnect();
      stage.destroy();
      layer.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    const ink = layer.current!;
    ink.destroyChildren();
    for (const box of boxes) {
      for (const [stroke, strokeWidth] of [["black", 4], ["white", 2]] as const) {
        ink.add(new Rect({ ...box, stroke, strokeWidth, strokeScaleEnabled: false }));
      }
    }
    ink.batchDraw();
  }, [boxes]);
  return <div ref={host} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden" />;
}
