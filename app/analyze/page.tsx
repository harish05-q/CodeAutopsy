import type { Metadata } from "next";
import { Dashboard } from "@/components/dashboard";

export const metadata: Metadata = { title: "Analysis workspace · CodeAutopsy" };

export default function AnalyzePage() {
  return <Dashboard />;
}
