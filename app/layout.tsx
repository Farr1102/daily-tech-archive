import type { Metadata } from "next";
import { SITE_URL, canonicalUrl, homeDescription, homeTitle } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: homeTitle(),
  description: homeDescription(),
  openGraph: {
    type: "website",
    title: homeTitle(),
    description: homeDescription(),
    siteName: "Daily Tech Archive",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
