import localFont from "next/font/local";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";

const bricolage = localFont({ src: "./fonts/bricolage-grotesque.woff2", weight: "200 800", variable: "--font-bricolage", display: "swap" });

export const metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://slaplab-by-roni.vercel.app"),
  title: "SlapLab — Virtual Slap Game",
  description: "নিজের ছবি দিয়ে মজার 3D virtual slap reaction game খেলুন। ছবি আপনার ডিভাইসেই থাকে।",
  keywords: [
    "virtual slap game",
    "online slap game",
    "3D slap game",
    "photo slap game",
    "নিজের ছবি দিয়ে গেম",
    "ভার্চুয়াল স্ল্যাপ গেম",
    "মজার অনলাইন গেম"
  ],
  applicationName: "SlapLab",
  authors: [{ name: "Roni Dev", url: "https://softbin.com.bd/our-team/roni-dev" }],
  creator: "Roni Dev",
  alternates: { canonical: "/" },
  robots: { index: true, follow: true, googleBot: { index: true, follow: true } },
  openGraph: {
    type: "website",
    title: "SlapLab — Virtual Slap Game",
    description: "নিজের ছবি দিয়ে মজার 3D virtual slap reaction game খেলুন।",
    siteName: "SlapLab",
    locale: "bn_BD",
    images: [{ url: "/thumbs/tanvir.webp", width: 512, height: 512, alt: "SlapLab virtual slap game" }]
  },
  twitter: {
    card: "summary_large_image",
    title: "SlapLab — Virtual Slap Game",
    description: "নিজের ছবি দিয়ে মজার 3D virtual slap reaction game খেলুন।",
    images: ["/thumbs/tanvir.webp"]
  },
  icons: { icon: "/favicon.svg" }
};

export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#173534" };

export default function RootLayout({ children }) {
  return <html lang="bn" className={bricolage.variable}><body>{children}<Analytics /></body></html>;
}
