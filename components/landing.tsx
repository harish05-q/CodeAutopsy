"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowUpRight, ArrowDown, GitBranch, Workflow, Layers3, ShieldAlert, BookOpen, ScanLine } from "lucide-react";
import { RepositoryCutaway } from "./repository-cutaway";

const previews = [
  { label: "Dependencies", icon: GitBranch, title: "Follow a module boundary.", file: "services/orchestrator.py", code: "from backend.app.agents.graph_agent import GraphAgent", detail: "The orchestrator imports the graph builder. The dependency view exposes incoming and outgoing local imports for each module." },
  { label: "Call graph", icon: Workflow, title: "Trace the next call.", file: "agents/graph_agent.py", code: "dep_graph = self.build_dependency_graph(ast_data, python_files)\ncall_graph = self.build_call_graph(ast_data, checkout_path)\nreturn dep_graph, call_graph", detail: "GraphAgent.run builds two distinct maps. The call graph lets you select a function and focus on its callers and callees." },
  { label: "Architecture", icon: Layers3, title: "Inspect the layer boundary.", file: "services/orchestrator.py", code: "from backend.app.agents.architecture_agent import ArchitectureAgent", detail: "Architecture inference lives in its own agent. The architecture report pairs the inferred pattern with confidence, alternative explanations and supporting evidence." },
  { label: "Risks", icon: ShieldAlert, title: "Read the rule behind a finding.", file: "services/risk_service.py", code: "if file_loc > 500:", detail: "This rule flags large Python modules at medium severity. Expand a finding in the workspace to read its location and suggested change." },
  { label: "Reports", icon: BookOpen, title: "Find a starting point.", file: "agents/documentation_agent.py", code: "return self._generate_fallback_docs(manifest, ast_data)", detail: "The documentation agent can generate a reading guide from static evidence. Open Onboarding to navigate its sections alongside your orientation checklist." },
];

export function Landing() {
  const [selected, select] = useState(0);
  const preview = previews[selected];
  return <div className="bench-home"><a href="#main-content" className="skip-nav">Skip to content</a>
    <header className="bench-header"><div className="bench-wrap"><Link className="bench-brand" href="/"><ScanLine/>CodeAutopsy</Link><nav aria-label="Product navigation"><a href="#explore">Report explorer</a><a href="#workflow">Workflow</a></nav><Link className="bench-launch" href="/analyze">Open workspace <ArrowUpRight size={16}/></Link></div></header>
    <main id="main-content">
      <section className="bench-hero bench-wrap"><div className="bench-intro"><p className="bench-label"><GitBranch size={15}/>Python repository analysis</p>
        <h1>The codebase,<br/><em>dissected.</em></h1>
        <p className="bench-lede">Trace imports, follow function calls and inspect the architecture behind a public GitHub repository. Start with a URL. Follow the evidence to the file.</p>
        <div className="bench-actions"><Link className="bench-cta" href="/analyze">Analyze a repository <ArrowUpRight size={18}/></Link><a href="#explore">Explore the reports <ArrowDown size={15}/></a></div>
      </div><RepositoryCutaway/></section>
      <section id="explore" className="bench-explore"><div className="bench-wrap">
        <div className="bench-section-title"><div><p className="bench-label">Inside the analyzer</p><h2>Read the evidence.</h2></div><p>Explore the report types through excerpts from CodeAutopsy’s own Python backend.</p></div>
        <div className="bench-reader"><div className="bench-index" role="group" aria-label="Report previews">{previews.map(({label,icon:Icon},i)=><button key={label} aria-pressed={selected===i} onClick={()=>select(i)}><Icon size={17}/>{label}<ArrowUpRight size={14}/></button>)}</div>
        <article aria-live="polite" className="bench-excerpt"><code>backend/app/{preview.file}</code><h3>{preview.title}</h3><pre>{preview.code}</pre><p>{preview.detail}</p></article></div>
      </div></section>
      <section id="workflow" className="bench-workflow bench-wrap"><div><p className="bench-label">Workflow</p><h2>From checkout<br/>to field guide.</h2><Link className="bench-cta" href="/analyze">Open the analyzer <ArrowUpRight size={17}/></Link></div>
        <ol>{[["Checkout","Choose a public repository and a branch, tag or commit."],["Map","Track parsing, graph construction and risk analysis as the run progresses."],["Inspect","Explore the completed revision through its graphs, findings and generated guide."]].map(([name,copy])=><li key={name}><strong>{name}</strong><p>{copy}</p></li>)}</ol>
      </section></main><footer className="bench-footer bench-wrap"><Link className="bench-brand" href="/"><ScanLine/>CodeAutopsy</Link><a href="#main-content">Back to top ↑</a></footer></div>;
}
