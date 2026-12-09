import datetime as dt

import pytest
import yaml

from backend.pipeline.medallion import TABLE_SPECS, DigestParams, dq_statements, gold_statements, q, silver_statements
from generate import _tables


def test_params_require_a_sunday_and_bounds():
    with pytest.raises(ValueError):
        DigestParams(as_of=dt.date(2026, 12, 7)).validate()
    with pytest.raises(ValueError):
        DigestParams(as_of=dt.date(2026, 12, 6), top_n=0).validate()
    p = DigestParams(as_of=dt.date(2026, 12, 6)).validate()
    assert p.iso_week == "2026-W49" and p.week_start == dt.date(2026, 11, 30)


def test_statements_create_every_spec_table_with_comments():
    p = DigestParams(as_of=dt.date(2026, 12, 6))
    sql = "\n".join(silver_statements("c.s") + gold_statements("c.s", p) + dq_statements("c.s", p))
    for name in TABLE_SPECS:
        assert f"CREATE OR REPLACE TABLE c.s.{name}" in sql
        assert f"INSERT INTO c.s.{name}" in sql
    assert "DATE'2026-09-07'" in sql and "rank_in_region <= 10" in sql and "days_to_end BETWEEN 0 AND 90" in sql
    assert "-l.foreignamount" in sql   # NetSuite sign flip


def test_q_escapes_with_backslash():
    assert q("it's") == "'it\\'s'"


def test_mapping_rows_reference_real_columns():
    doc = yaml.safe_load(open("app/backend/model/mapping.yml" if __import__("os").path.exists("app/backend/model/mapping.yml")
                              else "../app/backend/model/mapping.yml"))
    cols = {n: {c[0] for c in t.columns} for n, t in _tables().items()}
    cols.update({n: {c[0] for c in s[1]} for n, s in TABLE_SPECS.items()})
    assert len(doc["rows"]) >= 40 and {s["name"] for s in doc["systems"]} == {"Oracle NetSuite", "Microsoft Dynamics 365 F&O", "Global MDM"}
    for r in doc["rows"]:
        assert r["bronze_column"] in cols[r["bronze_table"]], r["mapping_id"]
        assert r["target_column"] in cols[r["target_table"]], r["mapping_id"]
        assert r["transformation"] and r["dq_check"]
