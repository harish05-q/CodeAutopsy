"use client";

import { useEffect, useState } from "react";
import { Check, Footprints } from "lucide-react";
import { fetchOnboarding } from "../api-client";
import { MarkdownRenderer } from "../markdown-renderer";

interface OnboardingProps {
  repoId: string;
  runId: string;
}

export function Onboarding({ repoId, runId }: OnboardingProps) {
  const [guide, setGuide] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [checklist, setChecklist] = useState<Array<{ text: string; done: boolean }>>([
    { text: "Locate the main entry points", done: false },
    { text: "Trace one flow across modules", done: false },
    { text: "Review a hotspot from the risk report", done: false },
    { text: "Find the project’s setup and test instructions", done: false }
  ]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrorMsg("");

    async function loadOnboarding() {
      try {
        const data = await fetchOnboarding(repoId, runId);
        if (active) {
          setGuide(data.content);
          setLoading(false);
        }
      } catch (err: any) {
        if (active) {
          setErrorMsg(err.message || "Failed to load onboarding field guide.");
          setLoading(false);
        }
      }
    }

    loadOnboarding();
    return () => { active = false; };
  }, [repoId, runId]);

  let insideFence = false;
  const contents = guide.split("\n").flatMap((line, i) => {
    if (line.trim().startsWith("```")) insideFence = !insideFence;
    const heading = !insideFence && /^#{1,3} (.+)/.exec(line);
    return heading ? [{ i, title: heading[1] }] : [];
  });

  const toggleCheck = (index: number) => {
    setChecklist(prev => prev.map((item, idx) => idx === index ? { ...item, done: !item.done } : item));
  };

  const progressPct = Math.round((checklist.filter(c => c.done).length / checklist.length) * 100);

  return (
    <section>
      <header className="report-heading">
        <div><h1>Onboarding guide</h1><p>Find entry points and follow the reading order generated for this run.</p></div>
      </header>

      {loading ? (
        <p className="report-empty card" role="status">Loading onboarding guide.</p>
      ) : errorMsg || !guide ? (
        <p className="report-empty card" role={errorMsg ? "alert" : "status"}>{errorMsg || "No guide available for this run."}</p>
      ) : (
        <div className="guide-layout">
          {/* Checklist Sidebar */}
          <aside className="guide-aside"><nav aria-label="Guide contents"><h2>Contents</h2>{contents.map(({i,title})=><a key={i} href={"#guide-heading-"+i}>{title}</a>)}</nav><article className="card overflow-hidden h-fit">
            <div className="border-b border-ink/10 bg-acid/55 p-5">
              <div className="flex items-center gap-2">
                <Footprints size={18} />
                <h2 className="display text-lg font-bold">Orientation Tasks</h2>
              </div>
              <p className="mt-1 text-[11px] text-ink/50">Check steps off as you orient yourself.</p>
            </div>
            <div className="p-3 space-y-1">
              {checklist.map((item, idx) => (
                <button 
                  key={item.text} 
                  onClick={() => toggleCheck(idx)}
                  aria-pressed={item.done}
                  className="flex w-full items-start gap-2.5 rounded-xl p-2.5 text-left text-xs transition hover:bg-white/60"
                >
                  <span className={`grid h-4 w-4 shrink-0 place-items-center rounded border text-[9px] font-bold ${item.done ? "border-ink bg-ink text-acid" : "border-ink/20 text-transparent"}`}>
                    <Check size={11} aria-hidden />
                  </span>
                  <span className={`font-semibold ${item.done ? "line-through opacity-45" : "text-ink/85"}`}>
                    {item.text}
                  </span>
                </button>
              ))}
            </div>
            <div className="mx-3 mb-3 p-3 rounded-xl bg-ink text-paper">
              <div className="mb-1 flex justify-between text-[9px] font-bold uppercase tracking-widest text-paper/70">
                <span>Task Progress</span>
                <span>{checklist.filter(c => c.done).length} / {checklist.length}</span>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-paper/15">
                <div className="h-full bg-acid transition-all duration-300" style={{ width: `${progressPct}%` }} />
              </div>
            </div>
          </article></aside>

          {/* Dynamic Markdown Guide content */}
          <article className="card p-6 sm:p-9 bg-white/55">
            <MarkdownRenderer content={guide} headingPrefix="guide-heading-" />
          </article>
        </div>
      )}
    </section>
  );
}
