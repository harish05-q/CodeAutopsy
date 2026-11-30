import json
import logging
import asyncio
from datetime import timedelta
from math import ceil
from typing import Optional
from uuid import uuid4
from fastapi import FastAPI, BackgroundTasks, Depends, HTTPException, Request, status, Header
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, HttpUrl
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, text
from sqlalchemy.exc import IntegrityError, OperationalError, TimeoutError as PoolTimeoutError

from backend.app.config import settings
from backend.app.domain.models import Repository, AnalysisRun, Artifact, ChatMessage, Symbol, Finding
from backend.app.domain.utils import generate_ulid
from backend.app.infrastructure.db import engine, get_db, AsyncSessionLocal, initialize_schema
from backend.app.services.orchestrator import Orchestrator, sse_manager
from backend.app.services.run_lifecycle import ACTIVE_STATUSES, LEASE_DURATION, database_now, expire_run_leases

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("codeautopsy")
ANALYSIS_ADMISSION_LOCK = 0x43414144

app = FastAPI(
    title="CodeAutopsy API",
    description="AI-powered code repository dissection and onboarding documentation generation",
    version="1.0.0"
)

# Enable CORS for frontend integration
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "Idempotency-Key", "X-Groq-API-Key"],
    expose_headers=["Retry-After"],
)

orchestrator = Orchestrator()

async def initialize_database() -> None:
    async with engine.begin() as conn:
        if conn.dialect.name == "postgresql":
            # Serialize startup DDL with other instances and job admission.
            await conn.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": ANALYSIS_ADMISSION_LOCK})
        await initialize_schema(conn)
        await expire_run_leases(conn, await database_now(conn))
        await conn.execute(text(
            "CREATE UNIQUE INDEX IF NOT EXISTS uq_analysis_active ON analysis_runs ((1)) "
            "WHERE status IN ('queued', 'analyzing')"
        ))


@app.on_event("startup")
async def on_startup():
    for delay in (1, 2, None):
        try:
            await initialize_database()
            logger.info("Database initialized successfully.")
            return
        except (OperationalError, PoolTimeoutError):
            if delay is None:
                raise RuntimeError("Database unavailable during startup. Check the database connection.") from None
            logger.warning("Database unavailable during startup. Retrying.")
            await asyncio.sleep(delay)


@app.exception_handler(OperationalError)
@app.exception_handler(PoolTimeoutError)
async def database_unavailable(_request: Request, _error: Exception) -> JSONResponse:
    logger.warning("A database operation was unavailable.")
    return JSONResponse(
        status_code=503,
        content={"detail": "The database is temporarily unavailable. Retry shortly."},
        headers={"Retry-After": "5"},
    )


@app.get("/healthz", include_in_schema=False)
async def health():
    return {"status": "ok"}


@app.get("/readyz", include_in_schema=False)
async def readiness():
    async with engine.connect() as conn:
        await conn.execute(text("SELECT 1"))
    return {"status": "ready"}


# DTO Schemas
class AnalyzeRequest(BaseModel):
    url: str
    ref: Optional[str] = "main"

class ChatRequest(BaseModel):
    question: str
    conversation_id: Optional[str] = None
    run_id: Optional[str] = None

def require_semantic() -> None:
    if not settings.SEMANTIC_ENABLED:
        raise HTTPException(
            status_code=503,
            detail="Semantic indexing and chat are disabled on this server. Static reports are available.",
        )

async def resolve_report_run(
    repo_id: str, run_id: Optional[str] = None, db: AsyncSession = Depends(get_db),
) -> AnalysisRun:
    query = select(AnalysisRun).where(
        AnalysisRun.repository_id == repo_id, AnalysisRun.status == "completed"
    )
    if run_id is not None:
        query = query.where(AnalysisRun.id == run_id)
    else:
        query = query.order_by(
            func.coalesce(AnalysisRun.completed_at, AnalysisRun.started_at).desc(),
            AnalysisRun.id.desc(),
        ).limit(1)

    run = await db.scalar(query)
    if run is None:
        raise HTTPException(status_code=404, detail="Completed analysis run not found.")
    return run


async def read_report_payload(db: AsyncSession, run_id: str, kind: str) -> str:
    payload = await db.scalar(select(Artifact.payload).where(
        Artifact.run_id == run_id, Artifact.kind == kind,
    ))
    if payload is None:
        raise HTTPException(status_code=404, detail="Report artifact is unavailable for this run.")
    return payload


def submission_response(run: AnalysisRun) -> dict:
    return {"repository_id": run.repository_id, "run_id": run.id, "status": run.status}


# ----------------------------------------------------
# ROUTES
# ----------------------------------------------------

@app.post("/api/v1/repositories/analyze", status_code=status.HTTP_202_ACCEPTED)
async def analyze_repository(
    request: AnalyzeRequest,
    background_tasks: BackgroundTasks,
    x_groq_api_key: Optional[str] = Header(default=None),
    idempotency_key: str = Header(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$"),
    db: AsyncSession = Depends(get_db)
):
    """
    Submits a GitHub repository for dissection. Clones, parses AST, structures graphs,
    and runs LLM document extraction in background.
    """
    try:
        owner, name = orchestrator.repo_agent.parse_github_url(request.url)
        ref = orchestrator.repo_agent.validate_ref(request.ref or "")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    url_str = f"https://github.com/{owner}/{name}"
    async def replay_submission():
        existing = (await db.execute(
            select(AnalysisRun, Repository.github_url)
            .join(Repository, Repository.id == AnalysisRun.repository_id)
            .where(AnalysisRun.idempotency_key == idempotency_key)
        )).one_or_none()
        if existing is None:
            return None
        prior_run, prior_url = existing
        if prior_url != url_str or prior_run.requested_ref != ref:
            raise HTTPException(status_code=409, detail="This submission key belongs to a different repository or ref.")
        return submission_response(prior_run)

    # Serialize quota checks and admissions across PostgreSQL workers. The expiry UPDATE
    # below takes SQLite's write lock until this same transaction completes.
    if db.bind.dialect.name == "postgresql":
        await db.execute(select(func.pg_advisory_xact_lock(ANALYSIS_ADMISSION_LOCK)))
    now = await database_now(db)
    await expire_run_leases(db, now)
    if (replay := await replay_submission()) is not None:
        await db.commit()
        return replay

    active_run = select(AnalysisRun.id).where(
        AnalysisRun.status.in_(ACTIVE_STATUSES)
    ).limit(1)
    busy_detail = "An analysis is already active. Wait for it to finish before starting another."
    if await db.scalar(active_run) is not None:
        await db.commit()
        raise HTTPException(status_code=429, detail=busy_detail, headers={"Retry-After": "5"})

    cutoff = now - timedelta(seconds=settings.ANALYSIS_RATE_WINDOW_SECONDS)
    oldest_slot = await db.scalar(
        select(AnalysisRun.started_at).where(AnalysisRun.started_at > cutoff)
        .order_by(AnalysisRun.started_at.desc()).offset(settings.ANALYSIS_RATE_LIMIT - 1).limit(1)
    )
    if oldest_slot is not None:
        retry_after = max(1, ceil((oldest_slot - cutoff).total_seconds()))
        await db.commit()
        raise HTTPException(
            status_code=429,
            detail=f"The analysis submission limit has been reached. Try again in {retry_after} seconds.",
            headers={"Retry-After": str(retry_after)},
        )
    
    # 1. Deduplicate Repository or create new record
    stmt = select(Repository).where(Repository.github_url == url_str)
    res = await db.execute(stmt)
    repo = res.scalar_one_or_none()

    if not repo:
        repo = Repository(
            id=generate_ulid(),
            github_url=url_str,
            owner=owner,
            name=name,
            default_branch=ref or "main"
        )
        db.add(repo)

    # 2. Spawn a new Analysis Run
    run = AnalysisRun(
        id=generate_ulid(),
        repository_id=repo.id,
        commit_sha=None,
        requested_ref=ref,
        idempotency_key=idempotency_key,
        lease_owner=str(uuid4()),
        lease_expires_at=now + LEASE_DURATION,
        started_at=now,
        status="queued",
        stage="clone",
        progress=0
    )
    run.repository = repo
    db.add(run)
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        if (replay := await replay_submission()) is not None:
            return replay
        if await db.scalar(active_run) is not None or "uq_analysis_active" in str(exc.orig):
            raise HTTPException(status_code=429, detail=busy_detail, headers={"Retry-After": "5"}) from exc
        raise

    # 3. Schedule asynchronous background process
    background_tasks.add_task(
        orchestrator.run_analysis,
        AsyncSessionLocal, # Pass session factory for thread-safety in background task
        repo.id,
        run.id,
        run.lease_owner,
        x_groq_api_key,
        ref,
    )

    return submission_response(run)


async def get_current_run(db: AsyncSession, run_id: str) -> AnalysisRun | None:
    run = await db.get(AnalysisRun, run_id)
    if run is not None and run.status in ACTIVE_STATUSES:
        now = await database_now(db)
        if run.lease_expires_at is not None and run.lease_expires_at <= now:
            await expire_run_leases(db, now, run_id)
            await db.commit()
            await db.refresh(run)
    return run

@app.get("/api/v1/analysis/{run_id}")
async def get_analysis_status(run_id: str, db: AsyncSession = Depends(get_db)):
    """Fetch status, stage, progress, and error code of a run."""
    run = await get_current_run(db, run_id)
    if not run:
        raise HTTPException(status_code=404, detail="Analysis run not found.")
        
    return {
        "run_id": run.id,
        "repository_id": run.repository_id,
        "status": run.status,
        "stage": run.stage,
        "progress": run.progress,
        "commit_sha": run.commit_sha,
        "requested_ref": run.requested_ref,
        "started_at": run.started_at,
        "completed_at": run.completed_at,
        "error_code": run.error_code
    }

@app.get("/api/v1/analysis/{run_id}/events")
async def get_analysis_events(run_id: str):
    """Server-Sent Event (SSE) stream for tracking analysis progress in real-time."""
    async def event_generator():
        # Get subscriber queue
        queue = sse_manager.subscribe(run_id)

        async def read_snapshot():
            async with AsyncSessionLocal() as session:
                run = await get_current_run(session, run_id)
                if run is None:
                    return None
                return {
                    "run_id": run.id, "repository_id": run.repository_id,
                    "stage": run.stage, "progress": run.progress,
                    "status": run.status, "error_code": run.error_code,
                }

        try:
            # Send the current state first: the background task starts before the
            # client connects, so earlier events (or even completion) may already be missed.
            snapshot = await read_snapshot()
            if snapshot is None:
                return
            yield f"event: stage.progress\ndata: {json.dumps(snapshot)}\n\n"
            if snapshot["status"] in ("completed", "failed"):
                return
            while True:
                try:
                    item = await asyncio.wait_for(queue.get(), timeout=15)
                except asyncio.TimeoutError:
                    # The owning worker may be on a different instance.
                    current = await read_snapshot()
                    if current is None:
                        return
                    if current == snapshot:
                        yield ": ping\n\n"
                        continue
                    item = {"event": "stage.progress", "data": current}
                snapshot = item["data"]
                yield f"event: {item['event']}\ndata: {json.dumps(snapshot)}\n\n"
                if snapshot["status"] in ("completed", "failed"):
                    return
        except Exception:
            logger.exception("[%s] Analysis event stream failed", run_id)
        finally:
            sse_manager.unsubscribe(run_id, queue)

    return StreamingResponse(event_generator(), media_type="text/event-stream")

@app.get("/api/v1/analysis/{run_id}/index", dependencies=[Depends(require_semantic)])
async def get_index_status(run_id: str, db: AsyncSession = Depends(get_db)):
    run = await db.get(AnalysisRun, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Analysis run not found.")
    return orchestrator.index_status(run.repository_id, run.id)

@app.post("/api/v1/analysis/{run_id}/index", status_code=status.HTTP_202_ACCEPTED,
          dependencies=[Depends(require_semantic)])
async def start_indexing(run_id: str, background_tasks: BackgroundTasks, db: AsyncSession = Depends(get_db)):
    run = await db.get(AnalysisRun, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="Analysis run not found.")
    if run.status != "completed" or not run.commit_sha:
        raise HTTPException(status_code=409, detail="Complete a new analysis before building a semantic index.")
    repository = await db.get(Repository, run.repository_id)
    existing = orchestrator.index_status(run.repository_id, run.id)
    if existing["status"] in ("queued", "indexing", "ready"):
        return existing
    job = {"status": "queued"}
    orchestrator.index_jobs[run.id] = job
    background_tasks.add_task(orchestrator.run_index, run.repository_id, run.id, repository.github_url, run.commit_sha)
    return job

@app.get("/api/v1/repositories/{repo_id}/overview")
async def get_repository_overview(
    run: AnalysisRun = Depends(resolve_report_run), db: AsyncSession = Depends(get_db),
):
    """Return overview statistics for a completed run."""
    manifest = json.loads(await read_report_payload(db, run.id, "manifest"))
    risk = json.loads(await read_report_payload(db, run.id, "risks"))
    architecture = json.loads(await read_report_payload(db, run.id, "architecture"))

    count = select(func.count()).select_from(Symbol).where(Symbol.run_id == run.id)
    total_classes = await db.scalar(count.where(Symbol.kind == "class"))
    total_funcs = await db.scalar(count.where(Symbol.kind.in_(["function", "method"])))

    # Map details to overview display
    return {
        "repository_id": run.repository_id,
        "run_id": run.id,
        "name": manifest.get("name"),
        "owner": manifest.get("owner"),
        "url": manifest.get("url"),
        "stats": [
            {"value": str(manifest.get("total_files")), "label": "Files", "note": f"{total_classes} classes"},
            {"value": str(len(manifest.get("file_list", []))), "label": "Modules", "note": "Python modules"},
            {"value": str(total_classes), "label": "Classes", "note": f"{total_funcs} functions"},
            {"value": str(total_funcs), "label": "Functions", "note": "Total declarations"}
        ],
        "frameworks": manifest.get("frameworks", ["Python"]),
        "architecture": {
            "pattern": architecture["pattern"],
            "confidence": architecture["confidence"],
            "reasoning": architecture["reasoning"]
        },
        "maintainability_score": risk["maintainability_score"],
        "avg_complexity": risk["avg_complexity"],
        "hotspots": risk["hotspots"],
        "status": run.status,
        "stage": run.stage,
        "progress": run.progress
    }

@app.get("/api/v1/repositories/{repo_id}/graphs/dependencies")
async def get_dependency_graph(
    run: AnalysisRun = Depends(resolve_report_run), db: AsyncSession = Depends(get_db),
):
    return json.loads(await read_report_payload(db, run.id, "dependency_graph"))

@app.get("/api/v1/repositories/{repo_id}/graphs/calls")
async def get_call_graph(
    run: AnalysisRun = Depends(resolve_report_run), db: AsyncSession = Depends(get_db),
):
    return json.loads(await read_report_payload(db, run.id, "call_graph"))

@app.get("/api/v1/repositories/{repo_id}/architecture")
async def get_architecture_report(
    run: AnalysisRun = Depends(resolve_report_run), db: AsyncSession = Depends(get_db),
):
    return json.loads(await read_report_payload(db, run.id, "architecture"))

@app.get("/api/v1/repositories/{repo_id}/onboarding")
async def get_onboarding_guide(
    run: AnalysisRun = Depends(resolve_report_run), db: AsyncSession = Depends(get_db),
):
    return {"content": await read_report_payload(db, run.id, "onboarding")}

@app.get("/api/v1/repositories/{repo_id}/risks")
async def get_risks_report(
    run: AnalysisRun = Depends(resolve_report_run), db: AsyncSession = Depends(get_db),
):
    return json.loads(await read_report_payload(db, run.id, "risks"))

@app.post("/api/v1/repositories/{repo_id}/chat", dependencies=[Depends(require_semantic)])
async def ask_repository_question(
    repo_id: str,
    request: ChatRequest,
    x_groq_api_key: Optional[str] = Header(default=None),
    db: AsyncSession = Depends(get_db)
):
    """
    RAG QA router. Matches question query against FAISS database
    and synthesizes source-grounded answers.
    """
    conv_id = request.conversation_id or generate_ulid()
    index_dir = None
    if request.run_id:
        run = await db.get(AnalysisRun, request.run_id)
        if run is None or run.repository_id != repo_id:
            raise HTTPException(status_code=404, detail="Analysis run not found for this repository.")
        if orchestrator.index_status(repo_id, run.id)["status"] != "ready":
            raise HTTPException(status_code=409, detail="Build the semantic index for this analysis first.")
        index_dir = orchestrator.index_path(repo_id, run.id)

    # 1. Record user message in DB
    user_msg = ChatMessage(
        id=generate_ulid(),
        repository_id=repo_id,
        conversation_id=conv_id,
        role="user",
        content=request.question,
        source_refs=[]
    )
    db.add(user_msg)
    await db.commit()

    # 2. Run QA RAG Pipeline
    from backend.app.agents.qa_agent import QaAgent

    api_key = (x_groq_api_key or settings.GROQ_API_KEY) if settings.GROQ_ENABLED else ""
    qa_agent = QaAgent(api_key=api_key, model_name=settings.GROQ_MODEL)
    loop = asyncio.get_running_loop()
    # Execute synchronous FAISS search and Groq call in threadpool to avoid blocking event loop
    response = await loop.run_in_executor(None, qa_agent.run, repo_id, request.question, index_dir)

    # 3. Record assistant message in DB
    assistant_msg = ChatMessage(
        id=generate_ulid(),
        repository_id=repo_id,
        conversation_id=conv_id,
        role="assistant",
        content=response.answer,
        source_refs=[s.model_dump() for s in response.sources]
    )
    db.add(assistant_msg)
    await db.commit()

    return {
        "conversation_id": conv_id,
        "answer": response.answer,
        "confidence": response.confidence,
        "sources": [s.model_dump() for s in response.sources]
    }
