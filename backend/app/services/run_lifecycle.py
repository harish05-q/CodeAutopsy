from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select, update

from backend.app.domain.models import AnalysisRun


ACTIVE_STATUSES = ("queued", "analyzing")
LEASE_DURATION = timedelta(seconds=90)
HEARTBEAT_SECONDS = 15


class LostRunLease(Exception):
    """A worker no longer owns a live lease for its run."""


async def database_now(db) -> datetime:
    value = await db.scalar(select(func.current_timestamp()))
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


async def expire_run_leases(db, now: datetime, run_id: str | None = None):
    query = update(AnalysisRun).where(
        AnalysisRun.status.in_(ACTIVE_STATUSES), AnalysisRun.lease_expires_at <= now,
    )
    if run_id is not None:
        query = query.where(AnalysisRun.id == run_id)
    await db.execute(query.values(
        status="failed", error_code="analysis_interrupted", completed_at=now,
        lease_owner=None, lease_expires_at=None,
    ))


async def update_owned_run(db, run_id: str, owner: str, *, claiming: bool = False, **values):
    """Fence each mutation with an unexpired ownership token in the write transaction."""
    now = await database_now(db)
    terminal = values.get("status") in ("completed", "failed")
    if terminal:
        values.update(completed_at=now, lease_owner=None, lease_expires_at=None)
    else:
        values["lease_expires_at"] = now + LEASE_DURATION
    # Check expiry at the write, including after a competing transaction releases the row.
    if db.bind.dialect.name == "postgresql":
        live_lease = AnalysisRun.lease_expires_at > func.timezone("UTC", func.clock_timestamp())
    else:
        live_lease = func.julianday(AnalysisRun.lease_expires_at) > func.julianday("now")
    result = await db.execute(
        update(AnalysisRun)
        .where(
            AnalysisRun.id == run_id,
            AnalysisRun.status == ("queued" if claiming else "analyzing"),
            AnalysisRun.lease_owner == owner,
            live_lease,
        )
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        raise LostRunLease(run_id)
