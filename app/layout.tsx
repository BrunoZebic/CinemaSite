import type { Metadata } from "next";
import { Fraunces, Inter, JetBrains_Mono, La_Belle_Aurore } from "next/font/google";
import "./globals.css";

const headingFont = Fraunces({
  variable: "--font-heading",
  subsets: ["latin"],
});

const bodyFont = Inter({
  variable: "--font-body",
  subsets: ["latin"],
});

const monoFont = JetBrains_Mono({
  variable: "--font-mono",
  subsets: ["latin"],
});

const handwritingFont = La_Belle_Aurore({
  variable: "--font-handwriting",
  weight: "400",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Live Cinema Premiere",
  description: "Synchronous online film premieres with intentional chat.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${headingFont.variable} ${bodyFont.variable} ${monoFont.variable} ${handwritingFont.variable}`}
      >
        {children}
      </body>
    </html>
  );
}
