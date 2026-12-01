"use client";

import { useRef, useState } from "react";
import { ArrowDownRight, GitBranch } from "lucide-react";

const layers = [
  { label: "API", path: "main.py", detail: "Accepts the analysis request and dispatches a run.", files: ["analyze_repository"] },
  { label: "Orchestration", path: "services/orchestrator.py", detail: "Coordinates checkout, parsing and report publication.", files: ["Orchestrator"] },
  { label: "Analysis", path: "agents/", detail: "Extracts symbols, builds graphs and infers architecture.", files: ["ast_agent.py", "graph_agent.py", "architecture_agent.py"] },
];

function Board({ index, active }: {index: number; active: boolean}) {
  const y = 65 + index * 90;
  const color = active ? "#e9a27c" : index === 2 ? "#9eb5a0" : "#bbc1ac";
  return <g transform={`translate(0 ${y})`} className={active ? "board lit" : "board"}>
    <path d="M62 64 273 -6 462 53 250 129Z" fill="#222923" stroke={color}/>
    <path d="m62 64 188 65v9L62 73z" fill="#424e43" stroke={color}/>
    <path d="m250 129 212-76v9l-212 76z" fill="#303a34" stroke={color}/>
    <g transform="matrix(1,-.34,.96,.33,83,63)" stroke={color} fill="none">
      <path d="M0 0h187v149H0z" strokeDasharray="3 4"/>
      {[0,1,2].map((n) => <g key={n} transform={`translate(${10+n*54} ${28+(n%2)*35})`}>
        <path d="M0 0h45v63H0z" fill={active ? "#664b3e" : "#3e5044"}/>
        <path d="M6 10h33M6 17h24M6 25h30M6 42h12m3 0h12"/>
        <path d="M22 63v15h26" strokeDasharray="3 3"/>
      </g>)}
    </g>
    <path d="M405 73h40l14-12h25" fill="none" stroke={color}/>
    <circle cx="484" cy="61" r="3" fill={color}/>
  </g>;
}

export function RepositoryCutaway() {
  const [selected, select] = useState(1);
  const stage = useRef<HTMLDivElement>(null);
  const current = layers[selected];
  return <figure className="cutaway">
    <figcaption><GitBranch size={15}/>CodeAutopsy <span>/ backend / app</span></figcaption>
    <div className="cut-stage" ref={stage} onPointerMove={event=>{
      if (event.pointerType !== "mouse" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      event.currentTarget.style.setProperty("--ry", (8*((event.clientX-bounds.left)/bounds.width-.5))+"deg");
      event.currentTarget.style.setProperty("--rx", (6*(.5-(event.clientY-bounds.top)/bounds.height))+"deg");
    }} onPointerLeave={()=>{stage.current?.style.removeProperty("--ry");stage.current?.style.removeProperty("--rx");}}>
      <svg viewBox="0 0 540 402" role="img" aria-label={"Exploded backend architecture. Selected layer: "+current.label}>
        <g fill="none" stroke="#899787" strokeDasharray="3 6" opacity=".6"><path d="M62 125v184M250 194v184M462 118v184M273 59v184"/></g>
        {[2,1,0].map(index=><g key={index} onPointerEnter={event=>{if(event.pointerType==="mouse") select(index);}} onClick={()=>select(index)}><Board index={index} active={index===selected}/></g>)}
      </svg>
    </div>
    <div className="cut-controls" role="group" aria-label="Inspect repository layers">{layers.map((l,i)=><button type="button" key={l.label} aria-pressed={selected===i} onClick={()=>select(i)}>{l.label}</button>)}</div>
    <div className="cut-detail" aria-live="polite"><ArrowDownRight size={18}/><div><code>{current.path}</code><p>{current.detail}</p><small>{current.files.join(" · ")}</small></div></div>
  </figure>;
}
