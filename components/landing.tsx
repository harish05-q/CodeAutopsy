"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { ArrowDown, ArrowRight, ArrowUpRight, Boxes, Braces, Database, GitBranch, Layers3, ScanLine, ShieldAlert, Terminal } from "lucide-react";

const layers = [
  { name: "API surface", path: "api/routes.py", body: "Start with the entry points that receive requests.", Icon: Terminal },
  { name: "Services", path: "core/services.py", body: "Trace the modules that carry out the request.", Icon: Boxes },
  { name: "Persistence", path: "data/models.py", body: "Find the boundary where services read or write data.", Icon: Database },
];

const examples = [
  { label: "Imports", Icon: GitBranch, title: "Follow an import chain.", description: "Select a module to see who imports it and what it depends on." },
  { label: "Architecture", Icon: Layers3, title: "Inspect each layer.", description: "Select an architectural boundary to see its responsibility in the request path." },
  { label: "Risks", Icon: ShieldAlert, title: "Read the evidence.", description: "Select a finding to see what the analyzer flagged and why it matters." },
];

const modules = [
  { path: "api/routes.py", incoming: "Application entry point", outgoing: "core/services.py", description: "HTTP routes delegate request handling to the service module." },
  { path: "core/services.py", incoming: "api/routes.py", outgoing: "data/models.py", description: "Services orchestrate operations and import the persistence models." },
  { path: "data/models.py", incoming: "core/services.py", outgoing: "No local imports", description: "The persistence module is a leaf in this example import graph." },
];

const findings = [
  { title: "Circular imports", severity: "High", file: "core/services.py", detail: "A service and its helper import each other. Extracting their shared contract breaks the cycle." },
  { title: "Branch-heavy handler", severity: "Medium", file: "api/routes.py", detail: "Multiple branches share one entry point. Separating validation makes the request paths easier to follow." },
];

export function Landing() {
  const [layer, setLayer] = useState(1);
  const [example, setExample] = useState(0);
  const [selection, setSelection] = useState(0);
  const page = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const reduceMotion = useRef(false);
  const tiltFrame = useRef<number | null>(null);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotion = () => {
      reduceMotion.current = preference.matches;
      if (preference.matches) {
        stage.current?.style.removeProperty("--tilt-x");
        stage.current?.style.removeProperty("--tilt-y");
      }
    };
    syncMotion();
    preference.addEventListener("change", syncMotion);
    return () => {
      preference.removeEventListener("change", syncMotion);
      if (tiltFrame.current !== null) window.cancelAnimationFrame(tiltFrame.current);
    };
  }, []);

  useEffect(() => {
    if (!page.current || !("IntersectionObserver" in window) || reduceMotion.current) return;
    const current = page.current;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          observer.unobserve(entry.target);
        }
      }
    }, { threshold: 0.12 });
    current.dataset.reveal = "on";
    current.querySelectorAll("[data-reveal]").forEach((section) => observer.observe(section));
    return () => {
      observer.disconnect();
      delete current.dataset.reveal;
    };
  }, []);

  const tilt = (event: PointerEvent<HTMLDivElement>) => {
    if (reduceMotion.current || event.pointerType !== "mouse" || !stage.current) return;
    if (tiltFrame.current !== null) window.cancelAnimationFrame(tiltFrame.current);
    const { clientX, clientY } = event;
    tiltFrame.current = window.requestAnimationFrame(() => {
      tiltFrame.current = null;
      const surface = stage.current;
      if (!surface || reduceMotion.current) return;
      const rect = surface.getBoundingClientRect();
      surface.style.setProperty("--tilt-x", ((0.5 - (clientY - rect.top) / rect.height) * 9) + "deg");
      surface.style.setProperty("--tilt-y", (((clientX - rect.left) / rect.width - 0.5) * 12) + "deg");
    });
  };

  const resetTilt = () => {
    if (tiltFrame.current !== null) window.cancelAnimationFrame(tiltFrame.current);
    tiltFrame.current = null;
    stage.current?.style.removeProperty("--tilt-x");
    stage.current?.style.removeProperty("--tilt-y");
  };

  const activeLayer = layers[layer];
  const selectedModule = modules[selection];
  const selectedFinding = findings[selection];

  return (
    <div ref={page} className="landing">
      <a href="#main-content" className="skip-nav">Skip to content</a>
      <header className="landing-header">
        <div className="landing-wrap landing-nav">
          <Link href="/" className="product-mark" aria-label="CodeAutopsy home"><ScanLine aria-hidden size={19} />CodeAutopsy<span aria-hidden>.</span></Link>
          <nav aria-label="Product navigation">
            <a href="#explore">Explore</a>
            <a href="#workflow">Workflow</a>
          </nav>
          <Link href="/analyze" className="landing-nav-action">Open workspace <ArrowUpRight aria-hidden size={15} /></Link>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        <section className="landing-hero">
          <div className="landing-wrap hero-grid">
            <div className="hero-copy">
              <div className="hero-kicker"><span />Repository analysis</div>
              <h1>Get to know<br />the codebase<span>.</span></h1>
              <p>Paste a public GitHub repository. Trace its Python imports and calls, see where the architecture changes layers, and find the code that deserves a closer look.</p>
              <div className="hero-actions">
                <Link href="/analyze" className="landing-primary">Analyze a repository <ArrowUpRight aria-hidden size={18} /></Link>
                <a href="#explore" className="landing-secondary">Explore a report <ArrowDown aria-hidden size={16} /></a>
              </div>
            </div>

            <div className="architecture-stage">
              <div className="stage-header"><span><span className="signal-dot" /> Repository structure</span><span>Interactive example</span></div>
              <div className="stage-space" ref={stage} onPointerMove={tilt} onPointerLeave={resetTilt}>
                <div className="stage-scene" aria-hidden="true">
                  <div className="scene-shadow" />
                  {layers.map(({ Icon, name, path }, index) => (
                    <div key={path} className={"scene-plate plate-" + index + (layer === index ? " plate-active" : "")}>
                      <div className="plate-icon"><Icon size={19} /></div>
                      <div><strong>{name}</strong><small>{path}</small></div>
                      <i />
                    </div>
                  ))}
                </div>
              </div>
              <div className="stage-footer">
                <div className="stage-controls" role="group" aria-label="Explore architecture layers">
                  {layers.map((item, index) => <button key={item.name} type="button" aria-pressed={layer === index} onClick={() => setLayer(index)}>{item.name}</button>)}
                </div>
                <p aria-live="polite"><strong>{activeLayer.path}</strong> {activeLayer.body}</p>
              </div>
            </div>
          </div>
        </section>

        <section id="explore" className="landing-wrap landing-explore" data-reveal>
          <div className="section-kicker"><Braces aria-hidden size={16} /> Report preview</div>
          <div className="landing-section-heading">
            <h2>Explore the evidence.</h2>
            <p>Try the analysis views on a small example before opening your own repository.</p>
          </div>
          <div className="example-panel">
            <div className="example-toolbar" role="group" aria-label="Report examples">
              {examples.map(({ label, Icon }, index) => (
                <button key={label} type="button" aria-pressed={example === index} onClick={() => { setExample(index); setSelection(0); }}><Icon aria-hidden size={16} />{label}</button>
              ))}
              <span>Sample report</span>
            </div>
            <div className="example-body">
              <div className="example-selector">
                <h3>{examples[example].title}</h3>
                <p>{examples[example].description}</p>
                <div role="group" aria-label="Report items">
                  {(example === 0 ? modules.map((item) => item.path) : example === 1 ? layers.map((item) => item.name) : findings.map((item) => item.title)).map((item, index) => (
                    <button key={item} type="button" aria-pressed={selection === index} onClick={() => setSelection(index)}>{item}<ArrowRight aria-hidden size={16} /></button>
                  ))}
                </div>
              </div>
              <div className="example-detail" aria-live="polite">
                {example === 0 && selectedModule && <>
                  <div>Incoming</div><code>{selectedModule.incoming}</code>
                  <div className="example-line" /><strong>{selectedModule.path}</strong><div className="example-line" />
                  <div>Outgoing</div><code>{selectedModule.outgoing}</code><p>{selectedModule.description}</p>
                </>}
                {example === 1 && layers[selection] && <>
                  <div>Selected layer</div><strong>{layers[selection].name}</strong><code>{layers[selection].path}</code><p>{layers[selection].body}</p>
                </>}
                {example === 2 && selectedFinding && <>
                  <div>{selectedFinding.severity} severity</div><strong>{selectedFinding.title}</strong><code>{selectedFinding.file}</code><p>{selectedFinding.detail}</p>
                </>}
              </div>
            </div>
          </div>
        </section>

        <section id="workflow" className="landing-workflow" data-reveal>
          <div className="landing-wrap">
            <div className="section-kicker"><GitBranch aria-hidden size={16} /> Analysis workflow</div>
            <h2>From URL to report.</h2>
            <ol>
              <li><Terminal aria-hidden size={23} /><h3>Submit a repository</h3><p>Use a public GitHub URL and choose a branch, tag or commit.</p></li>
              <li><Braces aria-hidden size={23} /><h3>Follow the scan</h3><p>Watch checkout, parsing, graph construction and report generation as they happen.</p></li>
              <li><Layers3 aria-hidden size={23} /><h3>Inspect the result</h3><p>Explore relationships, architecture evidence, onboarding notes and maintainability findings.</p></li>
            </ol>
            <Link href="/analyze" className="landing-primary">Open the analyzer <ArrowUpRight aria-hidden size={18} /></Link>
          </div>
        </section>
      </main>
      <footer className="landing-footer"><div className="landing-wrap"><Link href="/" className="product-mark"><ScanLine aria-hidden size={19} />CodeAutopsy<span aria-hidden>.</span></Link><Link href="/analyze">Analysis workspace <ArrowUpRight aria-hidden size={15} /></Link></div></footer>
    </div>
  );
}
