import type { Metadata } from "next";
import { HOLD_EARLY_SENDS } from "@/lib/forms/early-send";
import { TouchFeedback } from "@/components/motion/touch-feedback";
import { fraunces, inter } from "./_fonts/app-fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Hone | Treatment memory for electrologists",
    template: "%s · Hone",
  },
  description:
    "Electrolysis practice software that keeps each treated area's history and brings it forward before the next appointment.",
  metadataBase: new URL("https://hone.care"),
  applicationName: "Hone",
  authors: [{ name: "Hone" }],
  keywords: [
    "treatment memory for electrologists",
    "electrolysis treatment memory",
    "electrolysis charting software",
    "electrologist software",
    "electrolysis procedure records",
    "electrolysis practice software",
    "electrolysis treatment plans",
    "permanent hair removal software",
    "laser hair removal software",
  ],
  openGraph: {
    type: "website",
    title: "Hone | Treatment memory for electrologists",
    description:
      "Electrolysis practice software that keeps each treated area's history and brings it forward before the next appointment.",
    url: "https://hone.care",
    siteName: "Hone",
    locale: "en_CA",
  },
  twitter: {
    card: "summary_large_image",
    title: "Hone | Treatment memory for electrologists",
    description:
      "Electrolysis practice software that keeps each treated area's history and brings it forward before the next appointment.",
  },
  robots: {
    index: true,
    follow: true,
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${fraunces.variable} ${inter.variable}`}>
      <head>
        <script dangerouslySetInnerHTML={{ __html: HOLD_EARLY_SENDS }} />
      </head>
      <body>
        <TouchFeedback />
        {children}
      </body>
    </html>
  );
}
