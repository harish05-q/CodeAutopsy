"use client";

import { ArrowRight, ArrowUpRight, Code2, GitBranch, Layers3, ShieldAlert } from "lucide-react";
import type { ViewId } from "../mock-data";
import type { OverviewData } from "../api-client";
import { safeReportLink } from "../report-content";

interface OverviewProps {
  onNavigate: (view: ViewId) => void;
  repoData: OverviewData;
  onNewCase: () => void;
  commit: string | null;
  analyzedRef: string | null;
}

export function Overview({ onNavigate, repoData, onNewCase, commit, analyzedRef }: OverviewProps) {
  const repositoryLink = safeReportLink(repoData.url);
  return (
    <section aria-labelledby="repository-report-heading">
      <header className="report-heading">
        <div>
          <p className="report-kicker"><span className="report-dot" />Completed analysis</p>
          <h1 id="repository-report-heading">{repoData.name}</h1>
          <div className="report-meta">
            <span><GitBranch size={14} aria-hidden />{analyzedRef || "Default branch"}</span>
            {commit && <code title={commit}>{commit.slice(0, 12)}</code>}
            <span>{repoData.owner}</span>
            {repositoryLink && <a href={repositoryLink} target="_blank" rel="noopener noreferrer">View on GitHub <ArrowUpRight aria-hidden size={13} /></a>}
          </div>
        </div>
        <button onClick={onNewCase} type="button" className="workspace-button">Analyze another repository <ArrowUpRight aria-hidden size={15} /></button>
      </header>

      <div className="summary-measures" aria-label="Repository statistics">
        {repoData.stats.map((stat) => <article key={stat.label}><span>{stat.label}</span><strong>{stat.value}</strong><small>{stat.note}</small></article>)}
      </div>
      <nav className="overview-maps" aria-label="Explore relationship maps">
        <button onClick={() => onNavigate("dependencies")}><Layers3/><span><strong>Dependency map</strong><small>Explore module imports</small></span><ArrowUpRight/></button>
        <button onClick={() => onNavigate("calls")}><GitBranch/><span><strong>Call graph</strong><small>Trace callers and callees</small></span><ArrowUpRight/></button>
      </nav>
      <div className="report-grid">
        <article className="card report-block">
          <div className="report-block-title"><div><p><Layers3 size={17} aria-hidden />Architecture</p><h2>{repoData.architecture.pattern}</h2></div></div>
          <p className="report-description">{repoData.architecture.reasoning}</p>
          <div className="report-measure"><span>Inference confidence</span><strong>{repoData.architecture.confidence}%</strong></div>
          <meter min={0} max={100} value={repoData.architecture.confidence} aria-label="Architecture inference confidence" />
          <button type="button" className="report-link" onClick={() => onNavigate("architecture")}>Inspect architecture <ArrowRight size={16} aria-hidden /></button>
        </article>
        <article className="card report-block">
          <div className="report-block-title"><div><p><ShieldAlert size={17} aria-hidden />Maintainability</p><h2>{repoData.maintainability_score}<small> / 100</small></h2></div></div>
          <p className="report-description">Average complexity {repoData.avg_complexity} across analyzed functions and methods.</p>
          <ul className="report-hotspots">
            {repoData.hotspots.slice(0, 3).map((item) => <li key={item.file}><code title={item.file}>{item.file}</code><span className="report-severity" data-level={item.risk.toLowerCase()}>{item.risk}</span></li>)}
          </ul>
          {repoData.hotspots.length === 0 && <p className="report-description">No hotspots reported.</p>}
          <button type="button" className="report-link" onClick={() => onNavigate("risks")}>Review risk findings <ArrowRight size={16} aria-hidden /></button>
        </article>
      </div>
      {repoData.frameworks.length > 0 && <section className="report-stack" aria-label="Detected technologies">
        <Code2 size={18} aria-hidden /><h2>Detected technologies</h2>
        {repoData.frameworks.map((framework) => <span key={framework}>{framework}</span>)}
      </section>}
    </section>
  );
}
