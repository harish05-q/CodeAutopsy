import asyncio
import builtins
import shutil
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from backend.app.agents.repo_agent import RepositoryManifest


@pytest.fixture
def application(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite://")
    from backend.app import main

    return main


@pytest.mark.asyncio
async def test_reports_are_isolated_and_survive_a_failed_rerun(tmp_path, monkeypatch, application):
    main = application
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'reports.db'}")
    session_factory = async_sessionmaker(engine, expire_on_commit=False)
    analysis_dir = tmp_path / "analysis"
    analysis_dir.mkdir()
    (analysis_dir / "legacy.json").write_text("{}", encoding="utf-8")

    async def test_db():
        async with session_factory() as session:
            yield session

    async def checkout(repo_id, url, ref):
        path = tmp_path / ref
        path.mkdir()
        filename = f"{ref}.py"
        (path / filename).write_text(f"def {ref}():\n    return 1\n", encoding="utf-8")
        return path, RepositoryManifest(
            repository_id=repo_id, owner="example", name="repo", url=url, ref=ref,
            frameworks=["Python"], dependencies=[], total_files=1, total_lines_of_code=2,
            file_extensions={".py": 1}, file_list=[filename],
        )

    async def resolve_commit(path: Path):
        return ("a" if path.name == "first" else "b") * 40

    monkeypatch.setattr(main, "AsyncSessionLocal", session_factory)
    monkeypatch.setitem(main.app.dependency_overrides, main.get_db, test_db)
    monkeypatch.setattr(main.settings, "ANALYSIS_DIR", analysis_dir)
    monkeypatch.setattr(main.settings, "GROQ_API_KEY", "")
    monkeypatch.setattr(main.settings, "GROQ_ENABLED", False)
    monkeypatch.setattr(main.orchestrator.repo_agent, "run", checkout)
    monkeypatch.setattr(main.orchestrator.repo_agent, "resolve_commit", resolve_commit)

    try:
        async with engine.begin() as conn:
            await main.initialize_schema(conn)
        async with AsyncClient(transport=ASGITransport(app=main.app), base_url="http://test") as client:
            async def submit(ref):
                response = await client.post("/api/v1/repositories/analyze", headers={
                    "X-Groq-API-Key": "disabled-test", "Idempotency-Key": ref,
                }, json={
                    "url": "https://github.com/example/repo", "ref": ref,
                })
                assert response.status_code == 202
                return response.json()

            first, second = await submit("first"), await submit("second")
            assert first["repository_id"] == second["repository_id"]
            assert first["run_id"] != second["run_id"]
            repo = f"/api/v1/repositories/{first['repository_id']}"
            paths = ("overview", "graphs/dependencies", "graphs/calls", "risks", "architecture", "onboarding")

            async def fetch_reports(run_id=None):
                params = {"run_id": run_id} if run_id else None
                result = {}
                for path in paths:
                    response = await client.get(f"{repo}/{path}", params=params)
                    assert response.status_code == 200, response.text
                    result[path] = response.json()
                return result

            first_reports = await fetch_reports(first["run_id"])
            second_reports = await fetch_reports(second["run_id"])
            assert first_reports["overview"]["run_id"] == first["run_id"]
            assert second_reports["overview"]["run_id"] == second["run_id"]
            assert first_reports["graphs/dependencies"]["nodes"][0]["id"] == "first.py"
            assert second_reports["graphs/dependencies"]["nodes"][0]["id"] == "second.py"
            assert "first.py" in first_reports["onboarding"]["content"]
            assert "second.py" in second_reports["onboarding"]["content"]

            def fail_after_graph(*args):
                raise RuntimeError("injected risk-stage failure")

            with monkeypatch.context() as failure:
                failure.setattr(main.orchestrator.risk_service, "analyze", fail_after_graph)
                failed = await submit("failed")
            status = await client.get(f"/api/v1/analysis/{failed['run_id']}")
            assert (status.json()["status"], status.json()["stage"]) == ("failed", "risk")
            response = await client.get(f"{repo}/overview", params={"run_id": failed["run_id"]})
            assert response.status_code == 404

            # Fail partway through publishing, after another artifact was inserted in the transaction.
            async with engine.begin() as conn:
                await conn.execute(text("""
                    CREATE TRIGGER reject_risk_report BEFORE INSERT ON artifacts
                    WHEN NEW.kind = 'risks' BEGIN SELECT RAISE(ABORT, 'injected write failure'); END
                """))
            failed_publish = await submit("failed_publish")
            status = await client.get(f"/api/v1/analysis/{failed_publish['run_id']}")
            assert status.json()["status"] == "failed"
            async with session_factory() as session:
                persisted = await session.scalars(select(main.Artifact).where(
                    main.Artifact.run_id.in_([failed["run_id"], failed_publish["run_id"]]),
                ))
                assert persisted.all() == []

            shutil.rmtree(analysis_dir)
            assert await fetch_reports(first["run_id"]) == first_reports
            assert await fetch_reports(second["run_id"]) == second_reports
            assert await fetch_reports() == second_reports
            assert not analysis_dir.exists()
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_disabled_semantic_routes_short_circuit_imports_and_database(application, monkeypatch):
    monkeypatch.setattr(application.settings, "SEMANTIC_ENABLED", False)

    async def unexpected_database():
        pytest.fail("A disabled semantic route accessed the database")

    monkeypatch.setitem(application.app.dependency_overrides, application.get_db, unexpected_database)
    original_import = builtins.__import__

    def guarded_import(name, *args, **kwargs):
        if name.split(".")[0] in {"torch", "sentence_transformers", "faiss", "groq"}:
            pytest.fail(f"Disabled semantic route attempted to import {name}")
        return original_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", guarded_import)
    async with AsyncClient(transport=ASGITransport(app=application.app), base_url="http://test") as client:
        routes = [
            ("GET", "/api/v1/analysis/run/index", None),
            ("POST", "/api/v1/analysis/run/index", None),
            ("POST", "/api/v1/repositories/repo/chat", {"question": "How does this work?"}),
        ]
        for method, path, body in routes:
            response = await client.request(method, path, json=body)
            assert response.status_code == 503
            assert "disabled" in response.json()["detail"]


@pytest.mark.asyncio
async def test_analysis_admission_rejects_a_second_active_run(tmp_path, application, monkeypatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'admission.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    started = asyncio.Event()
    release = asyncio.Event()

    async def test_db():
        async with sessions() as session:
            yield session

    async def hold_analysis(*args):
        started.set()
        await release.wait()

    monkeypatch.setattr(application, "engine", engine)
    monkeypatch.setattr(application.orchestrator, "run_analysis", hold_analysis)
    monkeypatch.setitem(application.app.dependency_overrides, application.get_db, test_db)
    try:
        await application.on_startup()
        async with AsyncClient(transport=ASGITransport(app=application.app), base_url="http://test") as client:
            request = client.post("/api/v1/repositories/analyze", headers={"Idempotency-Key": "one"},
                                  json={"url": "https://github.com/example/one"})
            first = asyncio.create_task(request)
            try:
                await asyncio.wait_for(started.wait(), timeout=10)
                second = await client.post("/api/v1/repositories/analyze", headers={"Idempotency-Key": "two"},
                                           json={"url": "https://github.com/example/two"})
                assert second.status_code == 429
                assert second.headers["Retry-After"] == "5"
                assert "already active" in second.json()["detail"]
                async with engine.begin() as conn:
                    index = await conn.execute(text("PRAGMA index_list('analysis_runs')"))
                    assert any(row[1] == "uq_analysis_active" and row[2] and row[4] for row in index)
            finally:
                release.set()
                assert (await first).status_code == 202
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_lease_fences_progress_and_finalization_across_startups(tmp_path, application, monkeypatch):
    from datetime import timedelta
    from backend.app.services.run_lifecycle import LostRunLease, database_now, update_owned_run

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'leases.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    runs, artifacts = application.AnalysisRun, application.Artifact

    async def test_db():
        async with sessions() as session:
            yield session

    monkeypatch.setattr(application, "engine", engine)
    monkeypatch.setattr(application, "AsyncSessionLocal", sessions)
    monkeypatch.setitem(application.app.dependency_overrides, application.get_db, test_db)
    try:
        await application.on_startup()
        async with sessions.begin() as db:
            now = await database_now(db)
            db.add_all([
                application.Repository(id="repo", github_url="https://github.com/example/repo",
                                       owner="example", name="repo"),
                runs(id="finished", repository_id="repo", status="completed", completed_at=now),
                runs(id="active", repository_id="repo", status="queued",
                     lease_owner="owner", lease_expires_at=now + timedelta(seconds=90)),
                artifacts(id="guide", run_id="finished", kind="onboarding", relative_path="guide.md",
                          content_type="text/markdown", payload="Completed guide"),
            ])
        async with sessions.begin() as owner:
            await update_owned_run(owner, "active", "owner", claiming=True, status="analyzing", progress=20)
        await application.on_startup()
        async with sessions() as db:
            run = await db.get(runs, "active")
            assert (run.status, run.progress, run.lease_owner) == ("analyzing", 20, "owner")
        for values in ({"progress": 90}, {"status": "completed", "progress": 100}):
            with pytest.raises(LostRunLease):
                async with sessions.begin() as competing:
                    await update_owned_run(competing, "active", "competitor", **values)
        with pytest.raises(LostRunLease):
            async with sessions.begin() as stale_claim:
                await update_owned_run(stale_claim, "active", "owner", claiming=True, status="analyzing")

        async with sessions.begin() as db:
            now = await database_now(db)
            await db.execute(update(runs).where(runs.id == "active").values(lease_expires_at=now))
        with pytest.raises(LostRunLease):
            async with sessions.begin() as expired:
                await update_owned_run(expired, "active", "owner", status="completed", progress=100)
                expired.add(artifacts(id="stale", run_id="active", kind="onboarding",
                                      relative_path="guide.md", content_type="text/markdown", payload="Stale guide"))

        await application.on_startup()
        async with AsyncClient(transport=ASGITransport(app=application.app), base_url="http://test") as client:
            status = (await client.get("/api/v1/analysis/active")).json()
            assert (status["status"], status["progress"], status["error_code"]) == (
                "failed", 20, "analysis_interrupted"
            )
            events = await client.get("/api/v1/analysis/active/events")
            assert '"error_code": "analysis_interrupted"' in events.text
            report = await client.get("/api/v1/repositories/repo/onboarding")
            assert report.json() == {"content": "Completed guide"}
        async with sessions() as db:
            assert await db.get(artifacts, "stale") is None
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_concurrent_idempotent_submissions_and_retry_after_expiry(tmp_path, application, monkeypatch):
    from backend.app.services.run_lifecycle import database_now

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'idempotency.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    started, release = asyncio.Event(), asyncio.Event()
    scheduled = []

    async def test_db():
        async with sessions() as session:
            yield session

    async def hold_analysis(_factory, _repo_id, run_id, *_args):
        scheduled.append(run_id)
        started.set()
        await release.wait()

    monkeypatch.setattr(application, "engine", engine)
    monkeypatch.setattr(application.orchestrator, "run_analysis", hold_analysis)
    monkeypatch.setitem(application.app.dependency_overrides, application.get_db, test_db)
    url = "https://github.com/example/repo"
    try:
        await application.on_startup()
        async with AsyncClient(transport=ASGITransport(app=application.app), base_url="http://test") as client:
            missing_key = await client.post("/api/v1/repositories/analyze", json={"url": url})
            assert missing_key.status_code == 422

            async def submit(key, ref="main"):
                return await client.post("/api/v1/repositories/analyze", json={"url": url, "ref": ref},
                                         headers={"Idempotency-Key": key})

            tasks = [asyncio.create_task(submit("same-key")) for _ in range(2)]
            try:
                await asyncio.wait_for(started.wait(), timeout=10)
                done, _ = await asyncio.wait(tasks, timeout=10, return_when=asyncio.FIRST_COMPLETED)
                assert len(done) == 1
                assert done.pop().result().status_code == 202
            finally:
                release.set()
                first, second = await asyncio.gather(*tasks)
            assert first.json()["run_id"] == second.json()["run_id"]
            run_id = first.json()["run_id"]
            assert scheduled == [run_id]
            assert (await submit("same-key", "different")).status_code == 409

            async with sessions.begin() as db:
                now = await database_now(db)
                await db.execute(update(application.AnalysisRun).where(
                    application.AnalysisRun.id == run_id
                ).values(lease_expires_at=now))
            # Expiry is reconciled on status read even when the service did not restart.
            status = await client.get(f"/api/v1/analysis/{run_id}")
            assert status.json()["error_code"] == "analysis_interrupted"
            assert (await submit("same-key")).json()["run_id"] == run_id
            restarted = await submit("new-key")
            assert restarted.status_code == 202
            assert restarted.json()["run_id"] != run_id
            assert scheduled == [run_id, restarted.json()["run_id"]]
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_existing_artifact_table_is_upgraded_without_losing_rows(application):
    engine = create_async_engine("sqlite+aiosqlite://")
    try:
        async with engine.begin() as conn:
            await conn.execute(text("CREATE TABLE artifacts (run_id TEXT, kind TEXT)"))
            await conn.execute(text("INSERT INTO artifacts (run_id, kind) VALUES ('old', 'manifest')"))
            await conn.execute(text("CREATE TABLE analysis_runs (id TEXT PRIMARY KEY, status TEXT, started_at TIMESTAMP)"))
            await conn.execute(text("INSERT INTO analysis_runs (id, status) VALUES ('old-active', 'analyzing'), ('old-done', 'completed')"))
            await application.initialize_schema(conn)
            await application.initialize_schema(conn)
            result = await conn.execute(text("SELECT run_id, kind, payload FROM artifacts"))
            assert result.one() == ("old", "manifest", None)
            indexes = await conn.execute(text("PRAGMA index_list('artifacts')"))
            assert any(row[1] == "uq_artifacts_run_kind" and row[2] for row in indexes)
            leases = await conn.execute(text("SELECT id, lease_expires_at FROM analysis_runs"))
            assert dict(leases.all()) == {"old-active": "1970-01-01 00:00:00", "old-done": None}
    finally:
        await engine.dispose()
