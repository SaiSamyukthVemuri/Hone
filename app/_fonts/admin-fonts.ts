import localFont from "next/font/local";

// Constraint: its own family name, or the bold face would stay loaded and make the app's headings bold.
export const adminSans = localFont({
  src: [
    { path: "./inter-latin.woff2", weight: "400", style: "normal" },
    { path: "./inter-latin.woff2", weight: "500", style: "normal" },
    { path: "./inter-latin.woff2", weight: "700", style: "normal" },
  ],
  display: "swap",
  variable: "--font-admin",
  preload: false,
  adjustFontFallback: "Arial",
  declarations: [{ prop: "font-family", value: "Inter Admin" }],
});

export const adminMono = localFont({
  src: [{ path: "./dm-mono-latin.woff2", weight: "400", style: "normal" }],
  display: "swap",
  variable: "--font-admin-mono",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "font-family", value: "DM Mono" }],
});
