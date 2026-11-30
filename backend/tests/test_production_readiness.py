import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.exc import OperationalError


@pytest.fixture
def application(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "sqlite+aiosqlite://")
    from backend.app import main

    return main


@pytest.mark.asyncio
async def test_readiness_returns_a_retryable_response_without_connection_details(application, monkeypatch):
    class UnavailableEngine:
        def connect(self):
            raise OperationalError(None, None, OSError("private-connection-details"))

    monkeypatch.setattr(application, "engine", UnavailableEngine())
    async with AsyncClient(transport=ASGITransport(app=application.app), base_url="http://test") as client:
        assert (await client.get("/healthz")).json() == {"status": "ok"}
        response = await client.get("/readyz")
    assert response.status_code == 503
    assert response.headers["Retry-After"] == "5"
    assert "private-connection-details" not in response.text


@pytest.mark.asyncio
async def test_startup_retries_unavailable_database_with_backoff(application, monkeypatch):
    attempts = 0
    delays = []

    async def initialize():
        nonlocal attempts
        attempts += 1
        if attempts < 3:
            raise OperationalError(None, None, OSError("database not ready"))

    async def sleep(delay):
        delays.append(delay)

    monkeypatch.setattr(application, "initialize_database", initialize)
    monkeypatch.setattr(application.asyncio, "sleep", sleep)
    await application.on_startup()
    assert attempts == 3
    assert delays == [1, 2]
