import localFont from "next/font/local";

export const marketingInstrumentSans = localFont({
  src: [{ path: "./instrument-sans-400.woff2", weight: "400", style: "normal" }],
  display: "swap",
  variable: "--font-marketing-sans",
  preload: true,
  adjustFontFallback: "Arial",
  declarations: [{ prop: "font-family", value: "Instrument Sans" }],
});

export const marketingInstrumentSansMedium = localFont({
  src: [{ path: "./instrument-sans-500.woff2", weight: "500", style: "normal" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "font-family", value: "Instrument Sans" }],
});

export const marketingInstrumentSansSemiBold = localFont({
  src: [{ path: "./instrument-sans-600.woff2", weight: "600", style: "normal" }],
  display: "swap",
  preload: true,
  adjustFontFallback: false,
  declarations: [{ prop: "font-family", value: "Instrument Sans" }],
});

export const marketingInstrumentSansBold = localFont({
  src: [{ path: "./instrument-sans-700.woff2", weight: "700", style: "normal" }],
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "font-family", value: "Instrument Sans" }],
});

export const marketingSans = marketingInstrumentSans;
