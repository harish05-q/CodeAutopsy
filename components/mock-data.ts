export type ViewId = "overview" | "dependencies" | "calls" | "architecture" | "onboarding" | "risks" | "chat";

export const navItems: { id: ViewId; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "dependencies", label: "Dependencies" },
  { id: "calls", label: "Call graph" },
  { id: "architecture", label: "Architecture" },
  { id: "onboarding", label: "Onboarding" },
  { id: "risks", label: "Risks" },
  { id: "chat", label: "Repository chat" },
];
