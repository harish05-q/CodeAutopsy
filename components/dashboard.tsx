"use client";

import Link from "next/link";
import { useState, useEffect, useRef, useId, lazy, Suspense, type ReactNode } from "react";
import {
  ArrowUpRight, BookOpen, Boxes, Braces, Check, CircleHelp, Code2, FileCode2,
  GitBranch, Menu, MessageCircle, Plus, ScanLine, Search, Settings2, ShieldAlert, X,
} from "lucide-react";
import { navItems, type ViewId } from "./mock-data";
import { Overview } from "./views/overview";
import { Architecture } from "./views/architecture";
import { Onboarding } from "./views/onboarding";
import { Risks } from "./views/risks";
import { Chat } from "./views/chat";
import { fetchOverview, analyzeRepository, AnalysisRequestError, LOCAL_GROQ_SETTINGS, type AnalysisStatus, type OverviewData } from "./api-client";

import { trackAnalysis } from "./analysis-tracking";

const GraphView = lazy(() => import("./views/graph-view").then((module) => ({ default: module.GraphView })));

const TRACKED_RUN = "codeautopsy.trackedRun";

type SavedSubmission = { url: string; ref: string; key: string; runId?: string };

const analysisErrors: Record<string, string> = {
  analysis_interrupted: "Analysis was interrupted before it finished. Submit again to start a new run.",
  clone_failed: "Could not fetch the repository. Check its URL, access, and the requested ref.",
  ref_not_found: "The requested branch or tag was not found.",
  clone_timeout: "Git timed out while fetching the repository.",
  git_unavailable: "Git is unavailable on the analysis server.",
  no_python_source: "This repository has no Python files available to analyze.",
  repo_size_limit: "The repository exceeds the analysis size limit.",
  repo_file_limit: "The repository contains too many tracked files.",
  repo_output_limit: "Git exceeded the analysis output limit.",
  python_file_limit: "A Python source file exceeds the per-file size limit.",
  python_total_limit: "Python source exceeds the total size limit.",
  ast_symbol_limit: "The repository contains too many Python symbols.",
  graph_node_limit: "A generated graph exceeds the node limit.",
  graph_edge_limit: "A generated graph exceeds the edge limit.",
};

const icons = { 
  overview: BookOpen, 
  dependencies: Boxes, 
  calls: GitBranch, 
  architecture: Braces, 
  onboarding: FileCode2, 
  risks: ShieldAlert, 
  chat: MessageCircle 
};

export function Dashboard() {
  const [view, setView] = useState<ViewId>("overview");
  const [sidebar, setSidebar] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandsQuery, setCommandsQuery] = useState("");
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const navigationClose = useRef<HTMLButtonElement>(null);
  const navigationRail = useRef<HTMLElement>(null);
  const [commit, setCommit] = useState<string | null>(null);
  const [analyzedRef, setAnalyzedRef] = useState<string | null>(null);
  
  // Dynamic case state
  const [repoId, setRepoId] = useState<string | null>(null);
  const [repoData, setRepoData] = useState<OverviewData | null>(null);
  
  // Analysis running states
  const [newCase, setNewCase] = useState(false);
  const [url, setUrl] = useState("");
  const [ref, setRef] = useState("main");
  const [progress, setProgress] = useState(0);
  const [stage, setStage] = useState("idle");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [tracking, setTracking] = useState<{ runId: string } | null>(null);
  const [loadedRunId, setLoadedRunId] = useState<string | null>(null);
  const [retryLabel, setRetryLabel] = useState("");
  const [recoveryMsg, setRecoveryMsg] = useState("");
  const savedSubmission = useRef<SavedSubmission | null>(null);
  const submitting = useRef(false);
  
  // Custom API configurations
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");

  // Load API Key on client-side mount
  useEffect(() => {
    if (typeof window !== "undefined") {
      if (LOCAL_GROQ_SETTINGS) setApiKeyInput(localStorage.getItem("groq_api_key") || "");
      const saved = sessionStorage.getItem(TRACKED_RUN);
      if (!saved) return;
      let runId: string | undefined;
      try {
        const prior: SavedSubmission = JSON.parse(saved);
        if (typeof prior?.url === "string" && typeof prior.ref === "string" && typeof prior.key === "string") {
          savedSubmission.current = prior;
          setUrl(prior.url);
          setRef(prior.ref);
          runId = typeof prior.runId === "string" ? prior.runId : undefined;
          if (!runId) {
            setNewCase(true);
            setErrorMsg("The previous submission was not confirmed. Retry to check it using the same key.");
            setRetryLabel("Retry submission");
          }
        }
      } catch {
        // A previous dashboard version stored only the run ID.
        if (/^[0-9A-HJKMNP-TV-Z]{26}$/.test(saved)) runId = saved;
      }
      if (runId) {
        setNewCase(true);
        setIsAnalyzing(true);
        setTracking({ runId });
      }
    }
  }, []);

  const saveSettings = () => {
    if (typeof window !== "undefined") {
      localStorage.setItem("groq_api_key", apiKeyInput);
      setSettingsOpen(false);

    }
  };

  const selectView = (id: ViewId) => { 
    setView(id); 
    setSidebar(false); 
    setCommandOpen(false);
    setCommandsQuery(""); 
  };

  useEffect(() => {
    if (!tracking) return;
    const { runId } = tracking;
    const controller = new AbortController();
    const { signal } = controller;
    const clearSavedRun = () => {
      savedSubmission.current = null;
      sessionStorage.removeItem(TRACKED_RUN);
    };
    const onStatus = (payload: AnalysisStatus) => {
      setProgress(payload.progress);
      setStage(payload.stage);
      setRecoveryMsg("");
    };

    async function follow() {
      let result: AnalysisStatus | undefined;
      try {
        result = await trackAnalysis(runId, signal, onStatus, (delay) => {
          setRecoveryMsg("Waiting for the analysis server. Retrying in " + Math.ceil(delay / 1000) + " seconds.");
        });
      } catch (error) {
        if (signal.aborted) return;
        setRecoveryMsg("");
        setIsAnalyzing(false);
        if (error instanceof AnalysisRequestError && error.status === 404) {
          clearSavedRun();
          setErrorMsg("This analysis run could not be found. Start a new run.");
        } else {
          setErrorMsg("The analysis server is still unavailable. Reconnect to check this run.");
          setRetryLabel("Reconnect");
        }
        return;
      }
      if (!result || signal.aborted) return;
      if (result.status === "failed") {
        setErrorMsg(analysisErrors[result.error_code ?? ""] ?? ("Analysis failed during " + result.stage + "."));
        clearSavedRun();
        setIsAnalyzing(false);
        return;
      }

      try {
        const data = await fetchOverview(result.repository_id, runId, signal);
        if (signal.aborted) return;
        setRepoData(data);
        setCommit(result.commit_sha ?? null);
        setAnalyzedRef(result.requested_ref ?? null);
        setRepoId(result.repository_id);
        setLoadedRunId(runId);
        setView("overview");
        setNewCase(false);
        clearSavedRun();
      } catch {
        if (signal.aborted) return;
        setErrorMsg("Analysis completed, but the report could not be loaded.");
        setRetryLabel("Retry loading report");
      } finally {
        if (!signal.aborted) setIsAnalyzing(false);
      }
    }

    void follow();
    return () => controller.abort();
  }, [tracking]);

  const triggerAnalysis = async () => {
    const repositoryUrl = url.trim();
    const requestedRef = ref.trim();
    if (!repositoryUrl || submitting.current) return;

    const prior = savedSubmission.current;
    const request: SavedSubmission = prior?.url === repositoryUrl && prior.ref === requestedRef
      ? prior
      : { url: repositoryUrl, ref: requestedRef, key: crypto.randomUUID() };
    setIsAnalyzing(true);
    setErrorMsg("");
    setRetryLabel("");
    setRecoveryMsg("");
    if (request.runId) {
      setTracking({ runId: request.runId });
      return;
    }

    submitting.current = true;
    savedSubmission.current = request;
    sessionStorage.setItem(TRACKED_RUN, JSON.stringify(request));
    setTracking(null);
    setProgress(0);
    setStage("submitting");

    try {
      const response = await analyzeRepository(request.url, request.ref, request.key);
      request.runId = response.run_id;
      sessionStorage.setItem(TRACKED_RUN, JSON.stringify(request));
      setTracking({ runId: response.run_id });
    } catch (error) {
      setIsAnalyzing(false);
      if (error instanceof AnalysisRequestError && error.status < 500) {
        setErrorMsg(error.message);
        if (error.status === 429) setRetryLabel("Retry submission");
      } else {
        setErrorMsg("Submission was not confirmed. The server may be starting. Retry to check using the same key.");
        setRetryLabel("Retry submission");
      }
    } finally {
      submitting.current = false;
    }
  };

  const getStageLabel = (currentStage: string) => {
    switch (currentStage) {
      case "clone": return "Cloning repository";
      case "ast": return "Extracting AST symbols";
      case "graph": return "Constructing relationship graphs";
      case "embed": return "Creating semantic embeddings & FAISS index";
      case "risk": return "Checking maintainability and dependency risks";
      case "report": return "Generating reports";
      case "complete": return "Analysis complete";
      case "submitting": return "Submitting analysis";
      default: return "Waiting for the analyzer";
    }
  };


  useEffect(() => {
    const openCommands = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && repoId && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        setCommandsQuery("");
        setCommandOpen(true);
      }
      if (event.key === "Escape") setSidebar(false);
    };
    window.addEventListener("keydown", openCommands);
    return () => window.removeEventListener("keydown", openCommands);
  }, [repoId]);

  useEffect(() => {
    if (!sidebar) return;
    const rail = navigationRail.current;
    const focusFrame = window.requestAnimationFrame(() => navigationClose.current?.focus());
    const drawerLayout = window.matchMedia("(max-width: 800px)");
    const closeOnResize = () => { if (!drawerLayout.matches) setSidebar(false); };
    drawerLayout.addEventListener("change", closeOnResize);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      drawerLayout.removeEventListener("change", closeOnResize);
      const focused = document.activeElement;
      if (focused === document.body || rail?.contains(focused)) navigationToggle.current?.focus();
    };
  }, [sidebar]);

  const currentView = navItems.find((item) => item.id === view)?.label || "Overview";
  const stageIndex = stages.findIndex((item) => item.id === stage);
  const reportReady = repoId && loadedRunId && repoData;
  const openAnalysis = () => {
    setSidebar(false);
    if (reportReady) setNewCase(true);
    else document.getElementById("repository-url")?.focus();
  };

  const retry = () => {
    if (retryLabel === "Retry submission") {
      void triggerAnalysis();
    } else if (tracking) {
      setErrorMsg("");
      setRetryLabel("");
      setRecoveryMsg("");
      setIsAnalyzing(true);
      setTracking({ runId: tracking.runId });
    }
  };

  const submissionForm = (
    <form className="analysis-form" onSubmit={(event) => { event.preventDefault(); void triggerAnalysis(); }}>
      <label htmlFor="repository-url">Public GitHub repository</label>
      <div className="analysis-input"><GitBranch aria-hidden size={18} /><input id="repository-url" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://github.com/owner/repository" disabled={isAnalyzing} required spellCheck={false} /></div>
      <div className="analysis-form-actions">
        <div><label htmlFor="repository-ref">Branch, tag or commit</label><input id="repository-ref" className="workspace-field" value={ref} onChange={(event) => setRef(event.target.value)} placeholder="Default branch" disabled={isAnalyzing} spellCheck={false} /></div>
        <button type="submit" className="workspace-button workspace-primary" disabled={!url.trim() || isAnalyzing}>{isAnalyzing ? "Analysis in progress" : "Analyze repository"}<ArrowUpRight size={16} aria-hidden /></button>
      </div>
      {(isAnalyzing || tracking || recoveryMsg || errorMsg) && (
        <section className="analysis-progress" aria-label="Analysis progress">
          {isAnalyzing && (
            <>
              <div className="progress-caption"><span role="status">{getStageLabel(stage)}</span><strong>{progress}%</strong></div>
              <progress max={100} value={progress} aria-label="Analysis completion" />
              <ol className="analysis-stages" aria-label="Analysis stages">
                {stages.map((item, index) => (
                  <li key={item.id} data-state={stage === "complete" || index < stageIndex ? "done" : index === stageIndex ? "current" : "waiting"} aria-current={index === stageIndex ? "step" : undefined}>
                    <span>{stage === "complete" || index < stageIndex ? <Check size={12} aria-hidden /> : <i />}</span>{item.label}
                  </li>
                ))}
              </ol>
            </>
          )}
          {recoveryMsg && <p role="status" className="analysis-notice">{recoveryMsg}</p>}
          {errorMsg && <div role="alert" className="analysis-error"><p>{errorMsg}</p>{retryLabel && <button type="button" onClick={retry}>{retryLabel}</button>}</div>}
          {tracking && <p className="analysis-run">Run <code>{tracking.runId}</code></p>}
        </section>
      )}
    </form>
  );

  return (
    <div className="workspace">
      <a href="#workspace-main" className="skip-nav">Skip to report</a>
      {sidebar && <button type="button" onClick={() => setSidebar(false)} className="workspace-scrim" tabIndex={-1} aria-hidden="true" />}
      <aside ref={navigationRail} onKeyDown={(event) => {
        if (!sidebar || event.key !== "Tab") return;
        const controls = event.currentTarget.querySelectorAll<HTMLElement>("a[href], button:not(:disabled)");
        const first = controls[0];
        const last = controls[controls.length - 1];
        if ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }} id="report-navigation" className={"workspace-rail" + (sidebar ? " rail-open" : "")} aria-label="Workspace sidebar">
        <div className="rail-brand"><Link href="/" className="product-mark"><ScanLine size={19} aria-hidden />CodeAutopsy<span aria-hidden>.</span></Link><button ref={navigationClose} type="button" onClick={() => setSidebar(false)} className="workspace-icon rail-close" aria-label="Close navigation"><X size={18} /></button></div>
        <button type="button" className="rail-start" onClick={openAnalysis}><Plus size={17} aria-hidden />New analysis</button>
        {repoData && <p className="rail-repo"><GitBranch size={15} aria-hidden /><span title={repoData.owner + "/" + repoData.name}>{repoData.owner}/{repoData.name}</span></p>}
        <nav aria-label="Report sections" className="rail-nav">
          {navItems.map((item) => {
            const Icon = icons[item.id];
            return <button key={item.id} type="button" disabled={!reportReady && item.id !== "overview"} aria-current={view === item.id ? "page" : undefined} onClick={() => selectView(item.id)}><Icon aria-hidden size={17} /><span>{item.label}</span></button>;
          })}
        </nav>
        <div className="rail-footer">
          {LOCAL_GROQ_SETTINGS && <button type="button" onClick={() => setSettingsOpen(true)}><Settings2 size={17} aria-hidden />Settings</button>}
          <button type="button" onClick={() => setInfoOpen(true)}><CircleHelp size={17} aria-hidden />How it works</button>
        </div>
      </aside>

      <div className="workspace-body">
        <header className="workspace-header">
          <button ref={navigationToggle} type="button" className="workspace-icon workspace-menu" onClick={() => setSidebar(true)} aria-expanded={sidebar} aria-controls="report-navigation" aria-label="Open report navigation"><Menu size={19} /></button>
          <div className="workspace-crumb"><span>{reportReady ? repoData.owner + "/" + repoData.name : "Workbench"}</span><span aria-hidden>/</span><strong>{reportReady ? currentView : "New analysis"}</strong></div>
          {reportReady && (isAnalyzing || errorMsg) && <button type="button" className="workspace-button workspace-progress-button" onClick={() => setNewCase(true)}>{isAnalyzing ? "View progress" : "Analysis status"}</button>}
          {reportReady && <button type="button" className="workspace-button workspace-command" aria-label="Jump to report" onClick={() => { setCommandsQuery(""); setCommandOpen(true); }}><Search size={15} aria-hidden /><span>Jump to report</span><kbd>Ctrl K</kbd></button>}
        </header>
        <main id="workspace-main" className="workspace-main" tabIndex={-1}>
          {reportReady ? (
            <div key={view + loadedRunId} className="workspace-content reveal">
              {view === "overview" && <Overview onNavigate={selectView} repoData={repoData} onNewCase={() => setNewCase(true)} commit={commit} analyzedRef={analyzedRef} />}
              {(view === "dependencies" || view === "calls") && (
                <Suspense fallback={<p className="report-empty card" role="status">Opening graph view.</p>}>
                  <GraphView kind={view} repoId={repoId} runId={loadedRunId} />
                </Suspense>
              )}
              {view === "architecture" && <Architecture repoId={repoId} runId={loadedRunId} />}
              {view === "onboarding" && <Onboarding repoId={repoId} runId={loadedRunId} />}
              {view === "risks" && <Risks repoId={repoId} runId={loadedRunId} />}
              {view === "chat" && <Chat repoId={repoId} runId={loadedRunId} />}
            </div>
          ) : (
            <section className="workspace-intake reveal">
              <div className="intake-copy">
                <p className="bench-label"><Code2 size={16} aria-hidden /> Analysis workbench</p>
                <h1>Open a repository.</h1>
                <p>Start with a public Python repository on GitHub. The report maps its imports, calls, architecture, and most relevant maintainability findings.</p>
              </div>
              <div className="intake-columns"><div className="intake-panel"><h2>Repository source</h2>{submissionForm}</div>
                <aside className="intake-method"><h2>Inside the report</h2>
                  <dl><dt><GitBranch size={17}/>Relationship maps</dt><dd>Explore module imports and inferred function calls.</dd>
                  <dt><Braces size={17}/>Architecture</dt><dd>Inspect layers, confidence and the evidence behind each pattern.</dd>
                  <dt><ShieldAlert size={17}/>Review notes</dt><dd>Locate maintainability risks and follow the generated reading guide.</dd></dl>
                </aside></div>
            </section>
          )}
        </main>
      </div>

      {newCase && reportReady && <WorkspaceDialog title="New analysis" onClose={() => setNewCase(false)}>{submissionForm}</WorkspaceDialog>}
      {commandOpen && reportReady && (
        <WorkspaceDialog title="Jump to report" onClose={() => setCommandOpen(false)}>
          <label className="sr-only" htmlFor="report-search">Find a report section</label>
          <input id="report-search" data-dialog-focus className="workspace-field w-full" placeholder="Find a report section" value={commandsQuery} onChange={(event) => setCommandsQuery(event.target.value)} />
          <div className="dialog-nav">
            {navItems.filter((item) => item.label.toLowerCase().includes(commandsQuery.trim().toLowerCase())).map((item) => {
              const Icon = icons[item.id];
              return <button key={item.id} type="button" onClick={() => selectView(item.id)}><Icon size={16} aria-hidden />{item.label}</button>;
            })}
            {!navItems.some((item) => item.label.toLowerCase().includes(commandsQuery.trim().toLowerCase())) && <p>No matching report sections.</p>}
          </div>
        </WorkspaceDialog>
      )}
      {LOCAL_GROQ_SETTINGS && settingsOpen && (
        <WorkspaceDialog title="Workspace settings" onClose={() => setSettingsOpen(false)}>
          <form className="analysis-form" onSubmit={(event) => { event.preventDefault(); saveSettings(); }}>
            <label htmlFor="groq-key">Groq API key</label>
            <input id="groq-key" className="workspace-field" type="password" autoComplete="off" value={apiKeyInput} onChange={(event) => setApiKeyInput(event.target.value)} />
            <p className="workspace-caption">Saved in this browser and sent to the analysis server with analysis and chat requests. A key is useful only on servers with Groq enabled.</p>
            <button type="submit" className="workspace-button workspace-primary">Save settings</button>
          </form>
        </WorkspaceDialog>
      )}
      {infoOpen && (
        <WorkspaceDialog title="How analysis works" onClose={() => setInfoOpen(false)}>
          <ol className="workspace-help">
            <li><strong>Checkout</strong><p>The analyzer fetches the selected revision of a public GitHub repository.</p></li>
            <li><strong>Parse and map</strong><p>Tree-sitter extracts Python symbols and imports. CodeAutopsy builds dependency and approximate call graphs.</p></li>
            <li><strong>Generate reports</strong><p>Static findings, architecture evidence and onboarding notes are saved against the analysis run.</p></li>
          </ol>
          <Link href="/#workflow" className="workspace-button">Product overview <ArrowUpRight aria-hidden size={16} /></Link>
        </WorkspaceDialog>
      )}
    </div>
  );
}

const stages = [
  { id: "clone", label: "Checkout" },
  { id: "ast", label: "Parse" },
  { id: "graph", label: "Map" },
  { id: "risk", label: "Review" },
  { id: "report", label: "Report" },
];

function WorkspaceDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const previousFocus = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-dialog-focus]")?.focus();
    return () => {
      dialog.close();
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, []);

  return (
    <dialog ref={ref} className="workspace-dialog" aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose(); }} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="workspace-dialog-inner">
        <div className="workspace-dialog-heading"><h2 id={titleId}>{title}</h2><button type="button" className="workspace-icon" onClick={onClose} aria-label="Close dialog"><X size={19} /></button></div>
        {children}
      </div>
    </dialog>
  );
}
