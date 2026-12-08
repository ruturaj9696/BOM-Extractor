import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "BOM PDF to JSON Extractor (Local Ollama)",
  description:
    "Upload Bill of Material PDFs or images and extract fixed-schema JSON (item, make, description) using local Ollama vision models.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

