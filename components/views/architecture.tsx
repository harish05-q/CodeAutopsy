"use client";

import { useEffect, useState } from "react";
import { ChevronDown, Layers3 } from "lucide-react";
import { fetchArchitecture, type ArchitectureReport } from "../api-client";
import { isSafeArchitectureDiagram, isSafeDiagramSvg } from "../report-content";

interface ArchitectureProps {
  repoId: string;
  runId: string;
}

export function Architecture({ repoId, runId }: ArchitectureProps) {
  const [report, setReport] = useState<ArchitectureReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState("");
  const [diagramUrl, setDiagramUrl] = useState<string | null>(null);
  const [diagramUnavailable, setDiagramUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setErrorMsg("");

    async function loadArchitecture() {
      try {
        const data = await fetchArchitecture(repoId, runId);
        if (active) {
          setReport(data);
          setLoading(false);
        }
      } catch (err: any) {
        if (active) {
          setErrorMsg(err.message || "Failed to load architecture report.");
          setLoading(false);
        }
      }
    }

    loadArchitecture();
    return () => { active = false; };
  }, [repoId, runId]);

  useEffect(() => {
    setDiagramUrl(null);
    setDiagramUnavailable(false);
    const source = report?.mermaid_diagram;
    if (loading || !source) return;
    if (!isSafeArchitectureDiagram(source)) {
      setDiagramUnavailable(true);
      return;
    }

    let active = true;
    let imageUrl: string | undefined;
    async function renderDiagram(diagram: string) {
      try {
        const { default: mermaid } = await import("mermaid");
        if (!active) return;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          htmlLabels: false,
          flowchart: { htmlLabels: false, useMaxWidth: false },
          maxTextSize: 20_000,
          maxEdges: 200,
          suppressErrorRendering: true,
          theme: "base",
          themeVariables: {
            background: "#202522",
            primaryBorderColor: "#bd8e6f",
            primaryColor: "#f1d6c7",
            primaryTextColor: "#222524",
            lineColor: "#bcc7b8",
            secondaryColor: "#ecd9c1",
            tertiaryColor: "#d8ddd4",
          },
        });
        const { svg } = await mermaid.render("codeautopsy-" + crypto.randomUUID(), diagram);
        if (!active) return;
        if (!isSafeDiagramSvg(svg)) {
          setDiagramUnavailable(true);
          return;
        }
        imageUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        setDiagramUrl(imageUrl);
      } catch {
        if (active) setDiagramUnavailable(true);
      }
    }

    void renderDiagram(source);
    return () => {
      active = false;
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [loading, report?.mermaid_diagram]);

  return (
    <section>
      <header className="report-heading"><div><h1>Architecture report</h1><p>Inspect the inferred layers, diagram and evidence for this run.</p></div></header>
      {loading ? <p className="report-empty card" role="status">Loading architecture…</p> : errorMsg || !report ? (
        <p className="report-empty card" role="alert">{errorMsg || "No architecture report available."}</p>
      ) : (
        <>
          <div className="report-grid">
            <article className="card report-block">
              <div className="report-block-title"><div><p><Layers3 size={17} aria-hidden />Primary pattern</p><h2>{report.pattern}</h2></div></div>
              <p className="report-description">{report.reasoning}</p>
              <div className="report-measure"><span>Inference confidence</span><strong>{report.confidence}%</strong></div>
              <meter min={0} max={100} value={report.confidence} aria-label="Architecture inference confidence" />
            </article>
            <article className="card report-block">
              <div className="report-block-title"><div><p>Alternative pattern</p><h2>{report.alternative_pattern}</h2></div></div>
              <p className="report-description">{report.alternative_reasoning}</p>
              <div className="report-measure"><span>Inference confidence</span><strong>{report.alternative_confidence}%</strong></div>
              <meter min={0} max={100} value={report.alternative_confidence} aria-label="Alternative architecture confidence" />
            </article>
          </div>
          <div className="report-grid architecture-grid">
            <article className="card report-block">
              <div className="report-block-title"><div><p>Structure</p><h2>Layers</h2></div></div>
              <div className="architecture-layers">
                {report.layers.map((layer, index) => (
                  <details key={layer.name} className="architecture-layer" open={index === 0 ? true : undefined}>
                    <summary className="layer-summary"><Layers3 size={15} aria-hidden /><span>{layer.name}</span><ChevronDown size={15} aria-hidden /></summary>
                    <p>{layer.detail}</p>
                  </details>
                ))}
                {report.layers.length === 0 && <p className="report-description">No layers reported.</p>}
              </div>
            </article>
            <article className="card report-block">
              <div className="report-block-title"><div><p>Structure</p><h2>Layer diagram</h2></div></div>
              <div className="architecture-diagram">
                {diagramUrl ? (
                  <img src={diagramUrl} alt="Architecture diagram" />
                ) : diagramUnavailable ? (
                  <p className="report-description">This diagram could not be rendered securely.</p>
                ) : (
                  <p className="report-description" role="status">{report.mermaid_diagram ? "Rendering diagram…" : "No diagram available."}</p>
                )}
              </div>
            </article>
          </div>
          {report.evidence.length > 0 && <article className="card report-block architecture-evidence">
            <div className="report-block-title"><div><h2>Supporting evidence</h2></div></div>
            <ul>{report.evidence.map((item, index) => <li key={item + index}>{item}</li>)}</ul>
          </article>}
        </>
      )}
    </section>
  );
}
