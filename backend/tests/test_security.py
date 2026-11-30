import asyncio
from datetime import timedelta

import pytest
from httpx import ASGITransport, AsyncClient
from pydantic import ValidationError
from sqlalchemy import update
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from backend.app.agents.repo_agent import RepoAgent
from backend.tests.test_report_storage import application


@pytest.mark.asyncio
async def test_cors_allows_exact_origins_without_credentials(application):
    headers = {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,idempotency-key",
    }
    path = "/api/v1/repositories/analyze"
    async with AsyncClient(transport=ASGITransport(app=application.app), base_url="http://test") as client:
        for origin in application.settings.CORS_ORIGINS:
            allowed = await client.options(path, headers={**headers, "Origin": origin})
            assert allowed.status_code == 200
            assert allowed.headers["Access-Control-Allow-Origin"] == origin
            assert "Access-Control-Allow-Credentials" not in allowed.headers
        denied = await client.options(path, headers={**headers, "Origin": "https://unlisted.example"})
        assert denied.status_code == 400
        assert "Access-Control-Allow-Origin" not in denied.headers
        assert (await client.options(path, headers={
            **headers, "Origin": application.settings.CORS_ORIGINS[0],
            "Access-Control-Request-Headers": "x-unlisted",
        })).status_code == 400

    settings = type(application.settings)
    assert settings(DATABASE_URL="sqlite+aiosqlite://", CORS_ORIGINS=["https://example.com"]).CORS_ORIGINS
    for origin in ("*", "https://*.example.com", "https://example.com/path", "https://example.com/"):
        with pytest.raises(ValidationError):
            settings(DATABASE_URL="sqlite+aiosqlite://", CORS_ORIGINS=[origin])


@pytest.mark.asyncio
async def test_invalid_repositories_and_refs_rejected_before_admission(application):
    valid_url = "https://github.com/example/repo"
    bad_urls = (
        "http://github.com/example/repo", "ssh://github.com/example/repo",
        "https://github.com:443/example/repo", "https://github.com@example.com/example/repo",
        "https://github.com/example//repo", "https://github.com/example/repo/tree/main",
        "https://github.com/example/repo?", "https://github.com/example/repo#",
        "https://github.com/example/repo\n", "https://github.com/example/%2e%2e",
    )
    bad_refs = ("-option", "main\r", "hi there", "a..b", "a@{b}", "@", "a//b", "a/.b", "a.lock",
                "foo/bar.lock", "branch.", "a\\b", "a:b", "a?b", "a*b")
    async with AsyncClient(transport=ASGITransport(app=application.app), base_url="http://test") as client:
        for url, ref in [(url, "main") for url in bad_urls] + [(valid_url, ref) for ref in bad_refs]:
            response = await client.post(
                "/api/v1/repositories/analyze", headers={"Idempotency-Key": "invalid"}, json={"url": url, "ref": ref}
            )
            assert response.status_code == 400, (url, ref, response.text)
    agent = RepoAgent()
    assert agent.parse_github_url(" https://GitHub.com/example/repo.git/ ") == ("example", "repo")
    for ref in ("", "main", "release/v1.2", "v1.2.3", "a" * 40):
        assert agent.validate_ref(ref) == ref


@pytest.mark.asyncio
async def test_global_quota_is_durable_and_idempotent(tmp_path, application, monkeypatch):
    from backend.app.services.run_lifecycle import database_now

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'admission.db'}")
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    entered, release = asyncio.Event(), asyncio.Event()
    calls = []

    async def test_db():
        async with sessions() as session:
            yield session

    async def finish(_factory, _repo_id, run_id, *_args):
        calls.append(run_id)
        entered.set()
        await release.wait()
        async with sessions.begin() as db:
            await db.execute(update(application.AnalysisRun).where(application.AnalysisRun.id == run_id)
                             .values(status="completed", lease_owner=None, lease_expires_at=None))

    monkeypatch.setattr(application, "engine", engine)
    monkeypatch.setattr(application.orchestrator, "run_analysis", finish)
    monkeypatch.setattr(application.settings, "ANALYSIS_RATE_LIMIT", 1)
    monkeypatch.setattr(application.settings, "ANALYSIS_RATE_WINDOW_SECONDS", 60)
    monkeypatch.setitem(application.app.dependency_overrides, application.get_db, test_db)
    try:
        await application.on_startup()
        async with AsyncClient(transport=ASGITransport(app=application.app), base_url="http://test") as client:
            async def submit(key):
                return await client.post("/api/v1/repositories/analyze", headers={"Idempotency-Key": key},
                                         json={"url": "https://github.com/example/repo"})

            first = asyncio.create_task(submit("first"))
            try:
                await asyncio.wait_for(entered.wait(), timeout=10)
                duplicate, busy = await asyncio.gather(submit("first"), submit("busy"))
                assert duplicate.status_code == 202
                assert busy.status_code == 429 and busy.headers["Retry-After"] == "5"
            finally:
                release.set()
                accepted = await first
            assert duplicate.json()["run_id"] == accepted.json()["run_id"]
            assert calls == [accepted.json()["run_id"]]

            await application.on_startup()
            limited = await submit("new")
            assert limited.status_code == 429
            assert 0 < int(limited.headers["Retry-After"]) <= 60
            assert "submission limit" in limited.json()["detail"]
            assert (await submit("first")).json()["run_id"] == accepted.json()["run_id"]

            async with sessions.begin() as db:
                old = await database_now(db) - timedelta(seconds=61)
                await db.execute(update(application.AnalysisRun).values(started_at=old))
            after_window = await asyncio.gather(submit("new"), submit("competitor"))
            assert sorted(response.status_code for response in after_window) == [202, 429]
            assert len(calls) == 2
    finally:
        await engine.dispose()
