export const LOCAL_GROQ_SETTINGS = process.env.NODE_ENV === "development";
export const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "http://localhost:8000/api/v1";

export interface AnalyzeResponse {
  repository_id: string;
  run_id: string;
  status: string;
}

export interface OverviewStats {
  value: string;
  label: string;
  note: string;
}

export interface OverviewData {
  repository_id: string;
  run_id: string;
  name: string;
  owner: string;
  url: string;
  stats: OverviewStats[];
  frameworks: string[];
  architecture: {
    pattern: string;
    confidence: number;
    reasoning: string;
  };
  maintainability_score: number;
  avg_complexity: number;
  hotspots: Array<{ file: string; risk: string; score: number; color: string }>;
  status: string;
  stage: string;
  progress: number;
}

export interface GraphNode {
  id: string;
  type: string;
  position: { x: number; y: number };
  data: {
    label: string;
    kind: string;
    files: number;
    tone: string;
  };
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  animated: boolean;
  style: { stroke: string; strokeWidth: number };
  markerEnd: { type: string; color: string };
}

export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface ArchitectureReport {
  pattern: string;
  confidence: number;
  reasoning: string;
  layers: Array<{ name: string; detail: string }>;
  evidence: string[];
  alternative_pattern: string;
  alternative_confidence: number;
  alternative_reasoning: string;
  mermaid_diagram: string;
}

export interface OnboardingResponse {
  content: string;
}

export interface Finding {
  type: string;
  location: string;
  advice: string;
  risk: string;
  file_path: string;
  line: number | null;
}

export interface RisksResponse {
  maintainability_score: number;
  avg_complexity: number;
  findings: Finding[];
  hotspots: Array<{ file: string; risk: string; score: number; color: string }>;
}

export interface ChatSource {
  file_path: string;
  line_interval: [number, number];
  symbol: string;
  relevance_score: number;
}

export interface ChatResponse {
  conversation_id: string;
  answer: string;
  confidence: string;
  sources: ChatSource[];
}

function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (LOCAL_GROQ_SETTINGS && typeof window !== "undefined") {
    const key = localStorage.getItem("groq_api_key");
    if (key) {
      headers["X-Groq-API-Key"] = key;
    }
  }
  return headers;
}

/**
 * Initiates an analysis run for a given repository.
 */
export async function analyzeRepository(url: string, ref: string, idempotencyKey: string): Promise<AnalyzeResponse> {
  return analysisRequest(`${API_BASE}/repositories/analyze`, {
    method: "POST",
    headers: { ...getAuthHeaders(), "Idempotency-Key": idempotencyKey },
    body: JSON.stringify({ url, ref })
  });
}

/**
 * Fetches the overview details for a repository.
 */
export async function fetchOverview(repoId: string, runId: string, signal?: AbortSignal): Promise<OverviewData> {
  return analysisRequest(
    `${API_BASE}/repositories/${repoId}/overview?run_id=${encodeURIComponent(runId)}`, { signal }
  );
}

/**
 * Fetches the dependency graph.
 */
export async function fetchDependencyGraph(repoId: string, runId: string): Promise<GraphResponse> {
  const res = await fetch(`${API_BASE}/repositories/${repoId}/graphs/dependencies?run_id=${encodeURIComponent(runId)}`);
  if (!res.ok) throw new Error("Failed to fetch dependency graph");
  return res.json();
}

/**
 * Fetches the call graph.
 */
export async function fetchCallGraph(repoId: string, runId: string): Promise<GraphResponse> {
  const res = await fetch(`${API_BASE}/repositories/${repoId}/graphs/calls?run_id=${encodeURIComponent(runId)}`);
  if (!res.ok) throw new Error("Failed to fetch call graph");
  return res.json();
}

/**
 * Fetches the architecture report.
 */
export async function fetchArchitecture(repoId: string, runId: string): Promise<ArchitectureReport> {
  const res = await fetch(`${API_BASE}/repositories/${repoId}/architecture?run_id=${encodeURIComponent(runId)}`);
  if (!res.ok) throw new Error("Failed to fetch architecture report");
  return res.json();
}

/**
 * Fetches the onboarding guide.
 */
export async function fetchOnboarding(repoId: string, runId: string): Promise<OnboardingResponse> {
  const res = await fetch(`${API_BASE}/repositories/${repoId}/onboarding?run_id=${encodeURIComponent(runId)}`);
  if (!res.ok) throw new Error("Failed to fetch onboarding guide");
  return res.json();
}

/**
 * Fetches risks and hotspots.
 */
export async function fetchRisks(repoId: string, runId: string): Promise<RisksResponse> {
  const res = await fetch(`${API_BASE}/repositories/${repoId}/risks?run_id=${encodeURIComponent(runId)}`);
  if (!res.ok) throw new Error("Failed to fetch risks analysis");
  return res.json();
}

/**
 * Sends a QA chatbot query.
 */
export async function sendChatMessage(
  repoId: string,
  question: string,
  conversationId: string | null = null,
  runId: string | null = null,
): Promise<ChatResponse> {
  const res = await fetch(`${API_BASE}/repositories/${repoId}/chat`, {
    method: "POST",
    headers: getAuthHeaders(),
    body: JSON.stringify({ question, conversation_id: conversationId, run_id: runId })
  });
  if (!res.ok) throw new Error("Failed to send message to code assistant");
  return res.json();
}

export interface IndexStatus {
  status: "not_indexed" | "queued" | "indexing" | "ready" | "failed";
  message?: string;
}

export async function requestIndexStatus(runId: string, method: "GET" | "POST" = "GET"): Promise<IndexStatus> {
  const response = await fetch(`${API_BASE}/analysis/${runId}/index`, { method });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new AnalysisRequestError(response.status, typeof body?.detail === "string" ? body.detail : "Could not reach the semantic indexing service.");
  }
  return response.json();
}

export interface AnalysisStatus {
  run_id: string;
  repository_id: string;
  status: string;
  stage: string;
  progress: number;
  commit_sha?: string | null;
  requested_ref?: string | null;
  error_code: string | null;
}

/**
 * Fetches durable run status from whichever API instance serves the request.
 */
export async function fetchAnalysisStatus(runId: string, signal?: AbortSignal): Promise<AnalysisStatus> {
  return analysisRequest(`${API_BASE}/analysis/${encodeURIComponent(runId)}`, { signal });
}

export class AnalysisRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function analysisRequest<T>(url: string, init: RequestInit): Promise<T> {
  const timeout = AbortSignal.timeout(12_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  const response = await fetch(url, { ...init, signal, cache: "no-store" });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new AnalysisRequestError(
      response.status,
      typeof body?.detail === "string" ? body.detail : "The analysis server is temporarily unavailable."
    );
  }
  return response.json();
}
