from generate import MAX_ROWS, build_tables, ddl_statements, sql_literal


def test_every_table_has_1_to_100_rows():
    for name, t in build_tables().items():
        assert 1 <= len(t.rows) <= MAX_ROWS, name


def test_generation_is_deterministic():
    a, b = build_tables(), build_tables()
    assert {k: v.rows for k, v in a.items()} == {k: v.rows for k, v in b.items()}


def test_planted_scenarios_exist():
    t = build_tables()
    xref = t["bronze_mdm_xref"].rows
    by_golden = {}
    for x in xref:
        by_golden.setdefault(x["golden_channel_id"], set()).add(x["source_system"])
    assert sum(1 for s in by_golden.values() if s == {"NETSUITE", "D365"}) == 10  # cross-ERP duplicates
    assert any(x["xref_status"] == "RETIRED" for x in xref)                      # legacy intra-NetSuite duplicate
    keys = {(x["source_system"], x["source_key"]) for x in xref}
    d365_accounts = {(r["DATAAREAID"], r["ACCOUNTNUM"]) for r in t["bronze_d365_custtable"].rows}
    unmapped = [a for a in d365_accounts if ("D365", f"{a[0]}|{a[1]}") not in keys]
    assert len(unmapped) == 2                                                     # new account + intercompany
    assert any(r["voided"] == "T" for r in t["bronze_netsuite_transaction"].rows)
    assert sum(1 for r in t["bronze_netsuite_transaction"].rows if r["type"] == "CustCred") == 2
    assert any(r["LINEAMOUNT"] < 0 for r in t["bronze_d365_custinvoicetrans"].rows)
    golden = t["bronze_mdm_channel_golden"].rows
    assert {g["lifecycle_status"] for g in golden} == {"ACTIVE", "INACTIVE", "ONBOARDING"}
    assert any(g["legal_status"] == "BLOCKED" for g in golden)
    assert len({g["golden_channel_id"] for g in golden}) == len(golden)


def test_netsuite_sign_convention():
    t = build_tables()
    types = {r["id"]: r["type"] for r in t["bronze_netsuite_transaction"].rows}
    for line in t["bronze_netsuite_transactionline"].rows:
        assert (line["foreignamount"] < 0) == (types[line["transaction"]] == "CustInvc")


def test_sql_literal_uses_backslash_escape_not_doubled_quotes():
    assert sql_literal("d'achat", "STRING") == "'d\\'achat'"
    assert sql_literal(None, "STRING") == "NULL"


def test_ddl_has_comments_on_every_column():
    stmts = ddl_statements("c.s", build_tables())
    creates = [s for s in stmts if s.startswith("CREATE OR REPLACE TABLE")]
    assert len(creates) == 13
    for s in creates:
        body = s.split("(\n", 1)[1].rsplit("\n)", 1)[0]
        assert all("COMMENT '" in line for line in body.split(",\n"))
