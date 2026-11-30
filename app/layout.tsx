import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CodeAutopsy · See how a codebase fits together",
  description: "Analyze a public Python repository and explore its dependencies, architecture, and maintainability findings.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
