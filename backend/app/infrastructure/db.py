from os import getenv
from typing import AsyncGenerator
from sqlalchemy import inspect, text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession, AsyncConnection
from sqlalchemy.orm import declarative_base
from backend.app.config import settings

database_url = make_url(settings.DATABASE_URL)
if database_url.drivername in ("postgres", "postgresql"):
    database_url = database_url.set(drivername="postgresql+psycopg")
if getenv("RENDER") == "true" and database_url.get_backend_name() != "postgresql":
    raise RuntimeError("Render requires a PostgreSQL DATABASE_URL for persistent job and report storage.")
if database_url.get_backend_name() == "postgresql":
    engine = create_async_engine(
        database_url, pool_pre_ping=True, pool_size=2, max_overflow=2,
        pool_timeout=5, connect_args={"connect_timeout": 5},
    )
else:
    engine = create_async_engine(database_url)

# Session factory for generating db sessions
AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False
)

Base = declarative_base()

async def initialize_schema(conn: AsyncConnection) -> None:
    await conn.run_sync(Base.metadata.create_all)

    # Upgrade installations whose artifact rows previously held only filenames.
    columns = await conn.run_sync(lambda sync_conn: inspect(sync_conn).get_columns("artifacts"))
    if not any(column["name"] == "payload" for column in columns):
        add_payload = (
            "ALTER TABLE artifacts ADD COLUMN IF NOT EXISTS payload TEXT"
            if conn.dialect.name == "postgresql"
            else "ALTER TABLE artifacts ADD COLUMN payload TEXT"
        )
        await conn.execute(text(add_payload))
    await conn.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_artifacts_run_kind ON artifacts (run_id, kind)"
    ))

    run_columns = await conn.run_sync(lambda sync_conn: inspect(sync_conn).get_columns("analysis_runs"))
    existing = {column["name"] for column in run_columns}
    for name, column_type in (
        ("requested_ref", "VARCHAR(255)"), ("idempotency_key", "VARCHAR(128)"),
        ("lease_owner", "VARCHAR(36)"), ("lease_expires_at", "TIMESTAMP"),
    ):
        if name not in existing:
            guard = "IF NOT EXISTS " if conn.dialect.name == "postgresql" else ""
            await conn.execute(text(f"ALTER TABLE analysis_runs ADD COLUMN {guard}{name} {column_type}"))
    if "lease_expires_at" not in existing:
        # Runs from before leases cannot be resumed by this worker version.
        await conn.execute(text(
            "UPDATE analysis_runs SET lease_expires_at = '1970-01-01 00:00:00' "
            "WHERE status IN ('queued', 'analyzing') AND lease_expires_at IS NULL"
        ))
    await conn.execute(text(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_analysis_idempotency ON analysis_runs (idempotency_key)"
    ))
    await conn.execute(text(
        "CREATE INDEX IF NOT EXISTS ix_analysis_runs_started_at ON analysis_runs (started_at)"
    ))

async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """Dependency injection helper for FastAPI routes to access db session."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()
