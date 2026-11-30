import { AnalysisRequestError, fetchAnalysisStatus, type AnalysisStatus } from "./api-client";

const POLL_INTERVAL = 3_000;
const RECONNECT_WINDOW = 150_000;
const MAX_RETRY_DELAY = 12_000;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

export async function trackAnalysis(
  runId: string,
  signal: AbortSignal,
  onStatus: (status: AnalysisStatus) => void,
  onRetry: (delayMs: number) => void,
): Promise<AnalysisStatus | undefined> {
  let outageStarted: number | undefined;
  let delay = 1_000;
  while (!signal.aborted) {
    let status: AnalysisStatus;
    try {
      status = await fetchAnalysisStatus(runId, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof AnalysisRequestError && error.status === 404) throw error;
      outageStarted ??= Date.now();
      const remaining = RECONNECT_WINDOW - (Date.now() - outageStarted);
      if (remaining <= 0) throw error;
      onRetry(Math.min(delay, remaining));
      await wait(Math.min(delay, remaining), signal);
      delay = Math.min(delay * 2, MAX_RETRY_DELAY);
      continue;
    }
    if (signal.aborted) return;
    outageStarted = undefined;
    delay = 1_000;
    onStatus(status);
    if (status.status === "completed" || status.status === "failed") return status;
    await wait(POLL_INTERVAL, signal);
  }
}
