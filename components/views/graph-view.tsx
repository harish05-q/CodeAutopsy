"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, type Edge, type Node, type NodeProps, type ReactFlowInstance } from "@xyflow/react";
import { ArrowRight, Braces, Crosshair, Search } from "lucide-react";
import { fetchDependencyGraph, fetchCallGraph } from "../api-client";

type GraphModule = Node<{ label: string; kind: string; emphasis?: "selected" | "linked" | "muted" }>;

function ModuleNode({ data }: NodeProps<GraphModule>) {
  return (
    <div className="map-node" data-emphasis={data.emphasis}>
      <Handle type="target" position={Position.Left} className="map-handle" />
      <div><Braces aria-hidden size={13} /><span>{data.kind}</span></div>
      <strong title={data.label}>{data.label}</strong>
      <Handle type="source" position={Position.Right} className="map-handle" />
    </div>
  );
}

const nodeTypes = { module: ModuleNode };
const fitOptions = { padding: 0.19, maxZoom: 1.2 };

interface GraphViewProps {
  kind: "dependencies" | "calls";
  repoId: string;
  runId: string;
}

export function GraphView({ kind, repoId, runId }: GraphViewProps) {
  const [nodes, setNodes] = useState<GraphModule[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [neighborsOnly, setNeighborsOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const flow = useRef<ReactFlowInstance<GraphModule, Edge> | null>(null);
  const isCalls = kind === "calls";

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const read = isCalls ? fetchCallGraph : fetchDependencyGraph;
    void read(repoId, runId).then((data) => {
      if (!active) return;
      setNodes(data.nodes.map((item) => ({
        id: item.id, position: item.position, type: "module",
        data: { label: item.data.label, kind: item.data.kind },
      })));
      setEdges(data.edges.map(({ id, source, target }) => ({ id, source, target })));
      setSelected("");
      setQuery("");
      setFilter("");
      setNeighborsOnly(false);
    }).catch(() => {
      if (active) setError("The graph could not be loaded for this run.");
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [isCalls, repoId, runId]);

  const lookup = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const kinds = useMemo(() => Array.from(new Set(nodes.map((node) => node.data.kind))).sort(), [nodes]);
  const connections = useMemo(() => {
    const incoming = new Set<string>();
    const outgoing = new Set<string>();
    for (const edge of edges) {
      if (edge.target === selected) incoming.add(edge.source);
      if (edge.source === selected) outgoing.add(edge.target);
    }
    return { incoming, outgoing, neighbors: new Set([selected, ...incoming, ...outgoing]) };
  }, [selected, edges]);

  const graph = useMemo(() => {
    const search = query.trim().toLowerCase();
    const shown = new Set<string>();
    const visibleNodes = nodes.map((node): GraphModule => {
      const hidden = (filter !== "" && filter !== node.data.kind)
        || (!node.data.label.toLowerCase().includes(search))
        || (neighborsOnly && selected !== "" && !connections.neighbors.has(node.id));
      if (!hidden) shown.add(node.id);
      const emphasis = node.id === selected ? "selected" : connections.neighbors.has(node.id) ? "linked" : selected ? "muted" : undefined;
      return { ...node, hidden, data: { ...node.data, emphasis } };
    });
    const visibleEdges = edges.map((edge) => {
      const related = edge.source === selected || edge.target === selected;
      const color = related ? "#ff976e" : "#88877c";
      return {
        ...edge,
        hidden: !shown.has(edge.source) || !shown.has(edge.target),
        markerEnd: { type: MarkerType.ArrowClosed, color },
        style: { stroke: color, strokeWidth: related ? 2.2 : 1.15, opacity: !selected || related ? 1 : 0.27 },
      };
    });
    return { nodes: visibleNodes, edges: visibleEdges, count: shown.size };
  }, [connections, edges, filter, neighborsOnly, nodes, query, selected]);

  const showNode = (id: string) => {
    setSelected(id);
    setQuery("");
    setFilter("");
    window.requestAnimationFrame(() => {
      if (lookup.has(id)) void flow.current?.fitView({ ...fitOptions, nodes: [{ id }] });
    });
  };

  const connectionList = (label: string, entries: Set<string>) => (
    <div className="map-connections">
      <h3>{label}<span>{entries.size}</span></h3>
      {entries.size === 0 ? <p>None</p> : (
        <ul>{Array.from(entries).slice(0, 30).map((id) => (
          <li key={id}><button type="button" onClick={() => showNode(id)}><span title={lookup.get(id)?.data.label}>{lookup.get(id)?.data.label ?? id}</span><ArrowRight size={13} aria-hidden /></button></li>
        ))}</ul>
      )}
      {entries.size > 30 && <p>Showing the first 30 connections.</p>}
    </div>
  );

  return (
    <section>
      <header className="report-heading">
        <div><h1>{isCalls ? "Call graph" : "Dependency graph"}</h1>
          <p>{isCalls ? "Explore inferred function calls and their callers." : "Trace the local imports that connect modules."}</p></div>
      </header>
      {loading ? <p className="report-empty card" role="status">Loading graph…</p> : error ? <p className="report-empty card" role="alert">{error}</p> : (
        <div className="map-frame">
          <div className="map-toolbar">
            <label><Search size={15} aria-hidden /><input aria-label="Search graph nodes" placeholder={isCalls ? "Find a function" : "Find a module"} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
            <select aria-label="Filter node type" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="">All types</option>{kinds.map((item) => <option key={item}>{item}</option>)}</select>
            <button type="button" onClick={() => { void flow.current?.fitView(fitOptions); }}><Crosshair size={14} aria-hidden />Fit map</button>
            <span>{graph.count} / {nodes.length} nodes</span>
          </div>
          <div className="map-body">
            <div className="map-canvas" aria-label={isCalls ? "Interactive call graph" : "Interactive dependency graph"}>
              {nodes.length > 0 && <ReactFlow<GraphModule, Edge>
                nodes={graph.nodes} edges={graph.edges} nodeTypes={nodeTypes} fitView fitViewOptions={fitOptions}
                onInit={(instance) => { flow.current = instance; }}
                onNodeClick={(_, node) => setSelected(node.id)}
                onSelectionChange={({ nodes: selectedNodes }) => { if (selectedNodes[0]) setSelected(selectedNodes[0].id); }}
                onPaneClick={() => { setSelected(""); setNeighborsOnly(false); }}
                zoomOnScroll={false} preventScrolling={false}
                minZoom={0.12} maxZoom={2.5} nodesDraggable={false} nodesConnectable={false}
                onlyRenderVisibleElements
              >
                <Background gap={23} size={1} color="#6e6c61" />
                <Controls showInteractive={false} />
                {nodes.length > 8 && <MiniMap nodeColor={(node) => node.id === selected ? "#ff875a" : "#777b70"} maskColor="#25272466" />}
              </ReactFlow>}
              {graph.count === 0 && <p className="map-empty">{nodes.length ? "No nodes match these filters." : "No nodes were generated."}</p>}
            </div>
            <aside className="map-inspector" aria-label="Node connections">
              <p className="report-kicker">Selected {isCalls ? "function" : "module"}</p>
              {selected ? <>
                <h2>{lookup.get(selected)?.data.label ?? selected}</h2>
                <button className="workspace-button" type="button" aria-pressed={neighborsOnly} onClick={() => {
                  if (!neighborsOnly) {
                    setQuery("");
                    setFilter("");
                  }
                  setNeighborsOnly(!neighborsOnly);
                }}>Focus connections</button>
                {connectionList(isCalls ? "Called by" : "Imported by", connections.incoming)}
                {connectionList(isCalls ? "Calls" : "Imports", connections.outgoing)}
              </> : <div className="node-directory"><p>Select a node on the map or open a visible symbol below.</p><ul>{graph.nodes.filter(node => !node.hidden).slice(0, 20).map(node => <li key={node.id}><button onClick={() => showNode(node.id)}>{node.data.label}<ArrowRight size={13}/></button></li>)}</ul>{graph.count > 20 && <small>Search to narrow the list.</small>}</div>}
            </aside>
          </div>
        </div>
      )}
    </section>
  );
}
