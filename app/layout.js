import localFont from "next/font/local";
import "./globals.css";

const bricolage = localFont({ src: "./fonts/bricolage-grotesque.woff2", weight: "200 800", variable: "--font-bricolage", display: "swap" });

export const metadata = {
  title: "SlapLab — Virtual Slap Game",
  description: "A playful, browser-based 3D slap reaction game. Photos stay on your device.",
  icons: { icon: "/favicon.svg" }
};

export const viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", themeColor: "#173534" };

export default function RootLayout({ children }) {
  return <html lang="en" className={bricolage.variable}><body>{children}</body></html>;
}
