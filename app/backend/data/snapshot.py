"""Labelled synthetic fallback: a JSON snapshot exported from the real UC + Lakebase data by
``scripts/export_snapshot.py`` and shipped with the app. Served ONLY when the live tiers fail, always as
``source = "synthetic"`` (amber pill in the UI)."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

PATH = Path(__file__).with_name("snapshot.json")


@lru_cache(maxsize=1)
def load() -> dict:
    if not PATH.is_file():
        raise FileNotFoundError("snapshot.json not shipped")
    return json.loads(PATH.read_text())


def get(key: str, default=None):
    return load().get(key, default)
