import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import "./console.css";
import "./theme.css";
import "./session.css";
import "./gateway.css";
import "./chat-workspace.css";
import "./inference-checks.css";
import "./judge-comparison.css";
import "./command-palette.css";
import "./qol.css";
import "./local-setup.css";
import "./everyday.css";
import "./appearance.css";
import { DesktopPresence } from "./desktop-settings";
import { themeBootstrap } from "./theme.mjs";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });

const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: "Orbit — Local AI Command Center",
  description: "Manage, run, test, and compare local AI models from one command center.",
  openGraph: {
    title: "Orbit — Local AI Command Center",
    description: "Run, test, and compare local AI models from one serious control panel.",
    images: [{ url: "/og.png", width: 1200, height: 630, alt: "Orbit Local AI Command Center" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Orbit — Local AI Command Center",
    description: "Run, test, and compare local AI models from one serious control panel.",
    images: ["/og.png"],
  },
  icons: { icon: "/favicon.svg", shortcut: "/favicon.svg" },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      </head>
      <body className={`${geistSans.variable} ${geistMono.variable} antialiased`}>
        {" "}
        <DesktopPresence />
        {children}
      </body>
    </html>
  );
}
