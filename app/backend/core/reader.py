"""The ONE guarded read choke point: Lakebase → warehouse → labelled synthetic snapshot. Reads never raise."""
from __future__ import annotations

import datetime as dt
import logging
from typing import Any, Callable

log = logging.getLogger("uc12.reader")
Tier = tuple[str, Callable[[], Any]]


def envelope(source: str, data: Any, as_of: str | None = None, degraded_reason: str | None = None) -> dict:
    return {"source": source, "as_of": as_of or dt.datetime.now(dt.timezone.utc).isoformat(), "data": data,
            "degraded_reason": degraded_reason}


def read(name: str, *tiers: Tier, synthetic: Callable[[], Any] | None = None, empty: Any = None) -> dict:
    """Try each (source, fn) in order; the first that returns without raising wins. Then the shipped snapshot
    (``source = "synthetic"`` + the reasons the live tiers failed); finally an empty labelled payload."""
    reasons: list[str] = []
    for source, fn in tiers:
        try:
            return envelope(source, fn(), degraded_reason="; ".join(reasons) or None)
        except Exception as exc:  # noqa: BLE001 — degrade, never 5xx
            reasons.append(f"{source}: {type(exc).__name__}: {str(exc)[:160]}")
            log.info("read %s: tier %s failed: %s", name, source, exc)
    if synthetic is not None:
        try:
            data = synthetic()
            if data is not None:
                return envelope("synthetic", data, degraded_reason="; ".join(reasons) or "live tiers unavailable")
        except Exception as exc:  # noqa: BLE001
            reasons.append(f"synthetic: {type(exc).__name__}: {exc}")
    return envelope("synthetic", empty, degraded_reason="; ".join(reasons) or "no data")
