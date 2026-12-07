import { ImageResponse } from "next/og";

const PAPER = "#f7f4ee";
const INK = "#17211f";
const MUTED = "#556661";
const MINERAL = "#1e6b62";
const HAIRLINE = "#e2ddd3";

export const runtime = "edge";
export const alt =
  "Hone, electrolysis practice software: start the next treatment where the last one ended.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          height: "100%",
          width: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: PAPER,
          color: INK,
          padding: "76px",
        }}
      >
        <div style={{ display: "flex", fontSize: 30, color: MINERAL }}>
          Treatment memory for electrologists
        </div>

        <div style={{ display: "flex", flexDirection: "column" }}>
          <div
            style={{
              display: "flex",
              fontSize: 128,
              fontWeight: 700,
              letterSpacing: "-0.04em",
              lineHeight: 1,
            }}
          >
            Hone
          </div>
          <div style={{ display: "flex", fontSize: 46, marginTop: 22, lineHeight: 1.15, maxWidth: 900 }}>
            Start the next treatment where the last one ended.
          </div>
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: `1px solid ${HAIRLINE}`,
            paddingTop: 28,
            fontSize: 30,
            color: MUTED,
          }}
        >
          <div style={{ display: "flex" }}>Electrolysis practice software</div>
          <div style={{ display: "flex", color: INK }}>hone.care</div>
        </div>
      </div>
    ),
    { ...size },
  );
}
