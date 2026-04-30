import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Granola Meetings Agent",
  description: "Ask questions across your meeting transcripts.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen relative">
        <div className="relative z-10">{children}</div>
      </body>
    </html>
  );
}
