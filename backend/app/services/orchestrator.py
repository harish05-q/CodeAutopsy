import asyncio
from contextlib import suppress
import json
import logging
import shutil
import tempfile
from time import perf_counter
from pathlib import Path
from typing import Dict, Set, Optional
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError

from backend.app.config import settings
from backend.app.domain.models import Repository, Symbol, Finding, Artifact
from backend.app.domain.utils import AnalysisLimitError, generate_ulid

from backend.app.agents.repo_agent import RepoAgent, RepositoryFetchError
from backend.app.agents.ast_agent import AstAgent
from backend.app.agents.graph_agent import GraphAgent
from backend.app.agents.architecture_agent import ArchitectureAgent
from backend.app.agents.documentation_agent import DocumentationAgent
from backend.app.services.risk_service import RiskService
from backend.app.services.run_lifecycle import HEARTBEAT_SECONDS, LostRunLease, update_owned_run

logger = logging.getLogger(__name__)

class SSEManager:
    def __init__(self):
        self.listeners: Dict[str, Set[asyncio.Queue]] = {}

    def subscribe(self, run_id: str) -> asyncio.Queue:
        if run_id not in self.listeners:
            self.listeners[run_id] = set()
        queue = asyncio.Queue()
        self.listeners[run_id].add(queue)
        return queue

    def unsubscribe(self, run_id: str, queue: asyncio.Queue):
        if run_id in self.listeners:
            self.listeners[run_id].discard(queue)
            if not self.listeners[run_id]:
                del self.listeners[run_id]

    async def broadcast(self, run_id: str, event_type: str, data: dict):
        if run_id in self.listeners:
            payload = {"event": event_type, "data": data}
            for q in self.listeners[run_id]:
                await q.put(payload)

sse_manager = SSEManager()

class Orchestrator:
    def __init__(self):
        self.repo_agent = RepoAgent(
            max_size_mb=settings.MAX_REPO_SIZE_MB,
            max_files=settings.MAX_FILE_COUNT,
            clone_timeout=settings.CLONE_TIMEOUT_SECONDS,
            max_python_file_bytes=settings.MAX_PYTHON_FILE_BYTES,
            max_python_total_bytes=settings.MAX_PYTHON_TOTAL_BYTES,
        )
        self.graph_agent = GraphAgent(
            max_nodes=settings.MAX_GRAPH_NODES, max_edges=settings.MAX_GRAPH_EDGES,
            spring_layout_limit=settings.MAX_SPRING_LAYOUT_NODES,
        )
        self.risk_service = RiskService(max_cycle_findings=settings.MAX_CYCLE_FINDINGS)
        self.index_jobs: Dict[str, dict] = {}
        self.index_lock = asyncio.Lock()

    def parse_checkout(self, checkout: Path, files: list[str]):
        return AstAgent(
            max_file_bytes=settings.MAX_PYTHON_FILE_BYTES,
            max_total_bytes=settings.MAX_PYTHON_TOTAL_BYTES,
            max_symbols=settings.MAX_AST_SYMBOLS,
        ).run(checkout, files)

    def index_path(self, repository_id: str, run_id: str) -> Path:
        return settings.ANALYSIS_DIR / repository_id / "indexes" / run_id

    def index_status(self, repository_id: str, run_id: str) -> dict:
        index_dir = self.index_path(repository_id, run_id) / "faiss"
        if (index_dir / "index.faiss").is_file() and (index_dir / "chunks.json").is_file():
            return {"status": "ready"}
        return self.index_jobs.get(run_id, {"status": "not_indexed"})

    async def run_index(self, repository_id: str, run_id: str, url: str, commit_sha: str):
        if not settings.SEMANTIC_ENABLED:
            return
        from backend.app.agents.embedding_agent import EmbeddingAgent

        checkout = None
        try:
            async with self.index_lock:
                self.index_jobs[run_id] = {"status": "indexing"}
                checkout, manifest = await self.repo_agent.run(repository_id, url, commit_sha)
                ast_data = await asyncio.to_thread(self.parse_checkout, checkout, manifest.file_list)
                output = self.index_path(repository_id, run_id)
                output.parent.mkdir(parents=True, exist_ok=True)
                with tempfile.TemporaryDirectory(dir=output.parent) as scratch:
                    staged = Path(scratch) / "index"
                    agent = EmbeddingAgent(model_name=settings.EMBEDDING_MODEL)
                    count = await asyncio.to_thread(
                        agent.run, checkout, manifest.file_list, ast_data["symbols"], staged
                    )
                    if not count:
                        self.index_jobs[run_id] = {"status": "failed", "message": "No Python source was available to index."}
                        return
                    staged.rename(output)
                self.index_jobs.pop(run_id, None)
        except Exception:
            logger.exception("[%s] Semantic indexing failed", run_id)
            self.index_jobs[run_id] = {
                "status": "failed", "message": "Could not build the semantic index. See the backend log for details."
            }
        finally:
            if checkout is not None:
                shutil.rmtree(checkout, ignore_errors=True)

    async def run_analysis(
        self, db_session_factory, repository_id: str, run_id: str, lease_owner: str,
        groq_api_key: Optional[str] = None, ref: Optional[str] = None,
    ):
        """
        Runs the full analysis pipeline.
        Persists run-scoped reports and emits SSE events.
        """
        checkout_path = None
        heartbeat = None
        current_stage = "clone"
        current_progress = 0
        stage_started = perf_counter()

        async def update_status(
            stage: str, progress: int, status: str = "analyzing",
            error_code: Optional[str] = None, rows: Optional[list[Artifact | Symbol | Finding]] = None,
            *, claiming: bool = False, **details,
        ):
            nonlocal current_stage, current_progress, stage_started
            if current_stage != stage or status == "failed":
                logger.info("[%s] Stage %s took %.2fs", run_id, current_stage, perf_counter() - stage_started)
                stage_started = perf_counter()
            async with db_session_factory() as session:
                await update_owned_run(
                    session, run_id, lease_owner, claiming=claiming,
                    stage=stage, progress=progress, status=status, error_code=error_code, **details,
                )
                if rows:
                    session.add_all(rows)
                await session.commit()
            current_stage, current_progress = stage, progress
            
            await sse_manager.broadcast(run_id, "stage.progress", {
                "run_id": run_id,
                "repository_id": repository_id,
                "stage": stage,
                "progress": progress,
                "status": status,
                "error_code": error_code
            })

        async def renew_lease():
            while True:
                await asyncio.sleep(HEARTBEAT_SECONDS)
                try:
                    async with db_session_factory() as session:
                        await update_owned_run(session, run_id, lease_owner)
                        await session.commit()
                except LostRunLease:
                    return
                except SQLAlchemyError:
                    logger.warning("[%s] Could not renew analysis lease", run_id, exc_info=True)

        try:
            await update_status("clone", 10, claiming=True)
            heartbeat = asyncio.create_task(renew_lease())
            api_key = (groq_api_key or settings.GROQ_API_KEY) if settings.GROQ_ENABLED else ""

            async with db_session_factory() as session:
                stmt = select(Repository).where(Repository.id == repository_id)
                result = await session.execute(stmt)
                repo = result.scalar_one_or_none()
                repo_url = repo.github_url
                repo_ref = ref if ref is not None else repo.default_branch

            # ----------------------------------------------------
            # 1. Clone & Scan Manifest
            # ----------------------------------------------------
            logger.info(f"[{run_id}] Cloning repository: {repo_url} ref={repo_ref}")
            checkout_path, manifest = await self.repo_agent.run(repository_id, repo_url, repo_ref)
            if not manifest.file_list:
                await update_status("clone", 10, "failed", error_code="no_python_source")
                return
            commit_sha = await self.repo_agent.resolve_commit(checkout_path)
            await update_status("ast", 25, commit_sha=commit_sha)

            # ----------------------------------------------------
            # 2. Extract AST Symbols
            # ----------------------------------------------------
            logger.info(f"[{run_id}] Extracting AST symbols...")
            ast_data = await asyncio.to_thread(self.parse_checkout, checkout_path, manifest.file_list)
            
            symbols = [
                Symbol(
                    id=generate_ulid(),
                    run_id=run_id,
                    module_id=sym.get("file_path"),
                    kind=sym.get("kind"),
                    qualified_name=sym.get("qualified_name"),
                    file_path=sym.get("file_path"),
                    start_line=sym.get("start_line"),
                    end_line=sym.get("end_line"),
                    decorators=sym.get("decorators", []),
                    complexity=sym.get("complexity", 1)
                )
                for sym in ast_data.get("symbols", [])
            ]
            await update_status("graph", 45, rows=symbols)
            del symbols

            # ----------------------------------------------------
            # 3. Build Dependency & Call Graphs
            # ----------------------------------------------------
            logger.info(f"[{run_id}] Constructing graphs...")
            dep_graph, call_graph = await asyncio.to_thread(self.graph_agent.run, ast_data, checkout_path, manifest.file_list)
            
            await update_status("risk", 65)

            # ----------------------------------------------------
            # 4. Analyze Risks
            # ----------------------------------------------------
            # Compute code quality findings & hotspots
            logger.info(f"[{run_id}] Performing static risk analysis...")
            risk_report = await asyncio.to_thread(self.risk_service.analyze, run_id, ast_data, dep_graph)
            
            findings = [
                Finding(
                    id=generate_ulid(),
                    run_id=run_id,
                    rule_id=find.type,
                    severity=find.risk,
                    title=find.location,
                    file_path=find.file_path,
                    line=find.line,
                    evidence=find.advice,
                    recommendation=find.advice
                )
                for find in risk_report.findings
            ]
            await update_status("report", 80, rows=findings)
            del findings

            # ----------------------------------------------------
            # 5. Architecture Inference & Documentation Authored via Groq
            # ----------------------------------------------------
            logger.info(f"[{run_id}] Running architecture pattern inference...")
            architecture_agent = ArchitectureAgent(api_key=api_key, model_name=settings.GROQ_MODEL)
            arch_report = await asyncio.to_thread(
                architecture_agent.run,
                manifest=manifest.model_dump(),
                python_files=manifest.file_list,
                dependency_graph_nodes=dep_graph.get("nodes", [])
            )
            
            architecture_markdown = (
                f"# Architecture Pattern: {arch_report.pattern}\n\n"
                f"Confidence: {arch_report.confidence}%\n\n"
                f"## Reasoning\n{arch_report.reasoning}\n\n## Key Evidence\n"
                + "".join(f"- {evidence}\n" for evidence in arch_report.evidence)
                + "\n## Mermaid Diagram\n```mermaid\n"
                + arch_report.mermaid_diagram
                + "\n```\n"
            )

            logger.info(f"[{run_id}] Generating module summaries and onboarding guides...")
            documentation_agent = DocumentationAgent(api_key=api_key, model_name=settings.GROQ_MODEL)
            summaries, readme, onboarding = await asyncio.to_thread(
                documentation_agent.run,
                manifest=manifest.model_dump(),
                ast_data=ast_data
            )
            
            # Publish the complete report and terminal state in one transaction.
            json_reports = {
                "manifest": ("repository_manifest.json", manifest.model_dump()),
                "ast": ("ast_data.json", ast_data),
                "dependency_graph": ("dependency_graph.json", dep_graph),
                "call_graph": ("call_graph.json", call_graph),
                "risks": ("risk_report.json", risk_report.model_dump()),
                "architecture": ("architecture_report.json", arch_report.model_dump()),
                "module_summaries": ("module_summaries.json", summaries),
            }
            markdown_reports = {
                "architecture_markdown": ("architecture_report.md", architecture_markdown),
                "onboarding": ("onboarding_guide.md", onboarding),
                "readme": ("readme_generated.md", readme),
            }
            artifacts = [
                Artifact(id=generate_ulid(), run_id=run_id, kind=kind, relative_path=filename,
                         content_type="application/json", payload=json.dumps(data, allow_nan=False))
                for kind, (filename, data) in json_reports.items()
            ]
            artifacts.extend(
                Artifact(id=generate_ulid(), run_id=run_id, kind=kind, relative_path=filename,
                         content_type="text/markdown", payload=content)
                for kind, (filename, content) in markdown_reports.items()
            )
            await update_status("complete", 100, "completed", rows=artifacts)
            logger.info(f"[{run_id}] Analysis run completed successfully.")

        except LostRunLease:
            logger.info("[%s] Stopped analysis after losing its lease", run_id)
        except Exception as e:
            logger.exception(f"[{run_id}] Analysis failed.")
            code = e.code if isinstance(e, (RepositoryFetchError, AnalysisLimitError)) else f"{current_stage}_failed"
            with suppress(LostRunLease):
                await update_status(current_stage, current_progress, "failed", error_code=code)
        
        finally:
            if heartbeat is not None:
                heartbeat.cancel()
                with suppress(asyncio.CancelledError):
                    await heartbeat
            # Cleanup cloned repository path to free up space
            if checkout_path and checkout_path.exists():
                logger.info(f"[{run_id}] Cleaning up checkout directory: {checkout_path}")
                shutil.rmtree(checkout_path, ignore_errors=True)
