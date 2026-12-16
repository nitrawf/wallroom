import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Space_Grotesk } from "next/font/google";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  variable: "--font-display",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Wallroom — Perceptual 4K Wallpaper Curator & OKLab Darkroom",
  description:
    "Discover 4K wallpapers matched in OKLab space, audit fake-4K sharpness, QD-OLED near-black banding & widget safe zones, and harmonize live on your GPU with a WebGL2 3D-LUT.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      className={`${inter.variable} ${spaceGrotesk.variable} ${jetbrainsMono.variable} dark`}
    >
      <body className="min-h-screen bg-[var(--bg-void)] text-[var(--ink-primary)] antialiased selection:bg-[var(--accent)]/30 selection:text-white">
        {children}
      </body>
    </html>
  );
}
