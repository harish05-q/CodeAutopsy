"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ShieldAlert } from "lucide-react";
import { fetchRisks, type RisksResponse } from "../api-client";

const severityLevels = ["High", "Medium", "Low"] as const;
type SeverityFilter = "All" | (typeof severityLevels)[number];

export function Risks({ repoId, runId }: { repoId: string; runId: string }) {
  const [report, setReport] = useState<RisksResponse | null>(null);
  const [severity, setSeverity] = useState<SeverityFilter>("All");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setReport(null);
    setError("");
    setSeverity("All");
    void fetchRisks(repoId, runId)
      .then((data) => { if (active) setReport(data); })
      .catch(() => { if (active) setError("The risk report could not be loaded for this run."); });
    return () => { active = false; };
  }, [repoId, runId]);

  const findings = report?.findings ?? [];
  const visible = severity === "All" ? findings : findings.filter((finding) => finding.risk === severity);
  const sorted = [...visible].sort((a, b) => severityLevels.findIndex((level) => level === a.risk) - severityLevels.findIndex((level) => level === b.risk));

  return (
    <section>
      <header className="report-heading"><div><h1>Risk findings</h1><p>Review maintainability signals from this static analysis.</p></div></header>
      {error ? <p className="report-empty card" role="alert">{error}</p> : !report ? <p className="report-empty card" role="status">Loading risk findings…</p> : (
        <>
          <div className="summary-measures risk-measures" aria-label="Risk summary">
            <article><span>Maintainability</span><strong>{report.maintainability_score}<small> / 100</small></strong></article>
            <article><span>Average complexity</span><strong>{report.avg_complexity}</strong></article>
            <article><span>Open findings</span><strong>{findings.length}</strong></article>
          </div>
          <div className="report-grid risks-grid">
            <article className="card findings-panel">
              <header>
                <h2>Findings</h2>
                <div className="risk-filters" role="group" aria-label="Filter findings by severity">
                  {(["All", ...severityLevels] as const).map((filter) => (
                    <button type="button" key={filter} aria-pressed={filter === severity} onClick={() => setSeverity(filter)}>
                      {filter} <span>{filter === "All" ? findings.length : findings.filter((item) => item.risk === filter).length}</span>
                    </button>
                  ))}
                </div>
              </header>
              {sorted.length === 0 ? <p className="report-empty">{findings.length ? "No findings match this severity." : "No findings reported for this run."}</p> : sorted.map((item, index) => (
                <details key={item.type + item.location + index} className="finding-row">
                  <summary><span className="report-severity" data-level={item.risk.toLowerCase()}>{item.risk}</span><span><strong>{item.type}</strong><code>{item.location}</code></span><ChevronDown size={17} aria-hidden /></summary>
                  <div className="finding-evidence"><h3>Review note</h3><p>{item.advice}</p><code>{item.file_path}{item.line ? ":" + item.line : ""}</code></div>
                </details>
              ))}
            </article>
            <aside className="card report-block">
              <div className="report-block-title"><div><p><ShieldAlert size={17} aria-hidden />Hotspots</p><h2>Files to review</h2></div></div>
              {report.hotspots.length ? <ul className="hotspot-meters">{report.hotspots.map((item) => (
                <li key={item.file}><div><code title={item.file}>{item.file}</code><strong>{item.score}</strong></div><meter min={0} max={100} value={item.score} aria-label={item.file + " risk score"} /></li>
              ))}</ul> : <p className="report-description">No hotspots reported.</p>}
            </aside>
          </div>
        </>
      )}
    </section>
  );
}
