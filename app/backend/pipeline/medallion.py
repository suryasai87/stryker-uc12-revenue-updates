"""Medallion SQL for UC12 — one source of truth used by the weekly job (``spark.sql``) and the local bootstrap
(SQL warehouse). Every table is created with typed columns + COMMENTs (the ER explorer and Genie read them).

silver (as-of independent)
  silver_channel            golden channel conformed with the MDM region hierarchy + crosswalk coverage
  silver_channel_contract   contract master (typed booleans, term)
  silver_compliance_case    compliance cases (severity rank, open flag)
  silver_revenue_line       NetSuite + D365 revenue lines → golden channel (MDM crosswalk), signed revenue, USD (MDM FX)
  silver_dq_exception       lines excluded from revenue and why (voided, intercompany, unmapped, missing FX)
gold
  gold_channel_weekly_revenue  golden channel × ISO week net revenue (USD)
  gold_channel_scorecard       one row per golden channel as of the digest week (rolling window, rank, contract, compliance)
  gold_weekly_update_facts     the four weekly-update questions as rows (TOP / BOTTOM / ZERO_NEGATIVE / CONTRACT / COMPLIANCE)
  gold_dq_check_result         data-quality checks of the last run
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass

from backend.core.sqlrun import Runner


@dataclass(frozen=True)
class DigestParams:
    as_of: dt.date            # Sunday that closes the digest week
    top_n: int = 10
    bottom_n: int = 10
    rolling_weeks: int = 13
    contract_horizon_days: int = 90

    def validate(self) -> "DigestParams":
        if self.as_of.weekday() != 6:
            raise ValueError(f"as_of must be a Sunday (week end), got {self.as_of} ({self.as_of:%a})")
        for name, lo, hi in (("top_n", 1, 25), ("bottom_n", 1, 25), ("rolling_weeks", 1, 52), ("contract_horizon_days", 7, 365)):
            v = getattr(self, name)
            if not isinstance(v, int) or not lo <= v <= hi:
                raise ValueError(f"{name}={v!r} outside {lo}–{hi}")
        return self

    @property
    def window_start(self) -> dt.date:
        return self.as_of - dt.timedelta(days=7 * self.rolling_weeks - 1)

    @property
    def week_start(self) -> dt.date:
        return self.as_of - dt.timedelta(days=6)

    @property
    def iso_week(self) -> str:
        y, w, _ = self.as_of.isocalendar()
        return f"{y}-W{w:02d}"


def q(s: str) -> str:
    """SQL string literal (Spark/Databricks: backslash escapes; '' would concatenate two literals)."""
    return "'" + str(s).replace("\\", "\\\\").replace("'", "\\'") + "'"


def _create(fq: str, name: str, comment: str, cols: list[tuple[str, str, str]]) -> str:
    body = ",\n  ".join(f"`{c}` {t} COMMENT {q(cm)}" for c, t, cm in cols)
    return f"CREATE OR REPLACE TABLE {fq}.{name} (\n  {body}\n) COMMENT {q(comment)}"


def _insert(fq: str, name: str, cols: list[tuple[str, str, str]], select: str) -> str:
    return f"INSERT INTO {fq}.{name} ({', '.join('`' + c[0] + '`' for c in cols)})\n{select}"


# ───────────────────────────────────────────────────────── column specs (also used by tests + mapping validation)

SILVER_CHANNEL = [
    ("golden_channel_id", "STRING", "Golden channel id from the Global MDM box (enterprise key of a selling channel)"),
    ("channel_name", "STRING", "Surviving golden name"),
    ("channel_type", "STRING", "Distributor, Dealer, Agent, GPO, IDN or Tender agent"),
    ("country", "STRING", "Country ISO alpha-2"),
    ("country_name", "STRING", "Country name (MDM region hierarchy)"),
    ("sub_region", "STRING", "Commercial sub-region (MDM region hierarchy)"),
    ("region", "STRING", "Commercial region: Americas, EEMEA or APAC"),
    ("lifecycle_status", "STRING", "MDM lifecycle: ACTIVE, ONBOARDING or INACTIVE"),
    ("is_active", "BOOLEAN", "True when lifecycle_status = ACTIVE (the weekly update's definition of an active channel)"),
    ("legal_status", "STRING", "Current MDM legal status: CLEAR, UNDER_REVIEW or BLOCKED"),
    ("legal_status_since", "DATE", "Date the current legal status took effect"),
    ("compliance_tier", "STRING", "STANDARD or ENHANCED third-party due diligence"),
    ("survivorship_source", "STRING", "Source system that won survivorship"),
    ("survivorship_rule", "STRING", "Survivorship rule applied by MDM"),
    ("data_steward", "STRING", "Accountable stewardship team"),
    ("record_version", "INT", "Golden record version"),
    ("source_systems", "STRING", "Comma-separated ERPs holding a customer record for this channel (D365, NETSUITE)"),
    ("source_record_count", "INT", "Number of ERP customer records mapped to this golden channel (>1 = duplicates resolved)"),
]
SILVER_CONTRACT = [
    ("contract_id", "STRING", "Contract id"),
    ("golden_channel_id", "STRING", "Golden channel (FK silver_channel)"),
    ("contract_type", "STRING", "Agreement type"),
    ("franchise_scope", "STRING", "Franchises covered"),
    ("signed_date", "DATE", "Countersignature date"),
    ("start_date", "DATE", "Start date"),
    ("end_date", "DATE", "End date"),
    ("auto_renew", "BOOLEAN", "Renews automatically unless notice is given"),
    ("notice_period_days", "INT", "Non-renewal notice period (days)"),
    ("contract_status", "STRING", "ACTIVE, IN_RENEWAL, EXPIRED, TERMINATED or PENDING"),
    ("contract_owner", "STRING", "Owning commercial/legal team"),
    ("annual_commitment_usd", "DECIMAL(18,2)", "Annual purchase commitment (USD)"),
    ("term_days", "INT", "Contract term in days"),
]
SILVER_CASE = [
    ("case_id", "STRING", "Compliance case id"),
    ("golden_channel_id", "STRING", "Golden channel (FK silver_channel)"),
    ("case_type", "STRING", "Case category"),
    ("severity", "STRING", "HIGH, MEDIUM or LOW"),
    ("severity_rank", "INT", "3 = HIGH, 2 = MEDIUM, 1 = LOW"),
    ("case_status", "STRING", "OPEN, UNDER_REVIEW, REMEDIATION or CLOSED"),
    ("is_open", "BOOLEAN", "True unless case_status = CLOSED"),
    ("opened_date", "DATE", "Opened"),
    ("target_close_date", "DATE", "Target close"),
    ("closed_date", "DATE", "Closed (NULL while open)"),
    ("owner_function", "STRING", "Legal, Compliance, Regulatory Affairs or Trade Compliance"),
    ("restricts_sales", "BOOLEAN", "New orders need Compliance pre-approval while open"),
    ("summary", "STRING", "Case summary (restricted to Compliance, Legal and the Division Head in the app)"),
]
SILVER_LINE = [
    ("line_id", "STRING", "Conformed line id: NS-<transaction>-<line> or DX-<dataareaid>-<invoice>-<line>"),
    ("source_system", "STRING", "NETSUITE or D365"),
    ("source_doc", "STRING", "Source document number (NetSuite tranid / D365 INVOICEID)"),
    ("doc_type", "STRING", "INVOICE or CREDIT_MEMO"),
    ("doc_date", "DATE", "Document date"),
    ("week_start", "DATE", "Monday of the ISO week of doc_date"),
    ("iso_week", "STRING", "ISO week label YYYY-Www"),
    ("golden_channel_id", "STRING", "Golden channel resolved through the MDM crosswalk (FK silver_channel)"),
    ("region", "STRING", "Commercial region of the golden channel"),
    ("source_customer_key", "STRING", "Source customer key used for the crosswalk lookup"),
    ("source_legal_entity", "STRING", "NetSuite subsidiary id or D365 DATAAREAID"),
    ("item_code", "STRING", "SKU"),
    ("item_description", "STRING", "Line description"),
    ("franchise", "STRING", "Orthopaedics, MedSurg or Neurotechnology"),
    ("product_line", "STRING", "Product line (NetSuite class / D365 financial dimension, harmonised)"),
    ("quantity", "DECIMAL(18,2)", "Quantity in revenue sign (positive sold, negative credited)"),
    ("currency", "STRING", "Document currency"),
    ("amount_local", "DECIMAL(18,2)", "Signed revenue in document currency (+ invoice, − credit memo)"),
    ("fx_rate_to_usd", "DECIMAL(18,8)", "MDM month-average rate USD per unit of currency"),
    ("amount_usd", "DECIMAL(18,2)", "Signed revenue in USD = amount_local × fx_rate_to_usd"),
    ("match_method", "STRING", "MDM crosswalk match method of the source customer"),
]
SILVER_EXC = [
    ("exception_id", "STRING", "Exception id (= conformed line id)"),
    ("source_system", "STRING", "NETSUITE or D365"),
    ("source_doc", "STRING", "Source document number"),
    ("doc_date", "DATE", "Document date"),
    ("source_customer_key", "STRING", "Source customer key"),
    ("reason", "STRING", "VOIDED, INTERCOMPANY, UNMAPPED_CUSTOMER or MISSING_FX"),
    ("currency", "STRING", "Document currency"),
    ("amount_local", "DECIMAL(18,2)", "Signed amount in document currency"),
    ("amount_usd", "DECIMAL(18,2)", "Signed amount in USD where an FX rate exists"),
    ("detail", "STRING", "Plain-language explanation"),
]
GOLD_WEEKLY = [
    ("golden_channel_id", "STRING", "Golden channel"),
    ("channel_name", "STRING", "Golden channel name"),
    ("channel_type", "STRING", "Channel type"),
    ("region", "STRING", "Commercial region"),
    ("sub_region", "STRING", "Commercial sub-region"),
    ("country", "STRING", "Country ISO alpha-2"),
    ("week_start", "DATE", "Monday of the ISO week"),
    ("iso_week", "STRING", "ISO week YYYY-Www"),
    ("net_usd", "DECIMAL(18,2)", "Net revenue USD (invoices − credit memos)"),
    ("invoice_usd", "DECIMAL(18,2)", "Invoiced revenue USD"),
    ("credit_usd", "DECIMAL(18,2)", "Credit memos USD (positive number)"),
    ("line_count", "INT", "Revenue lines"),
    ("source_systems", "STRING", "ERPs contributing this week"),
]
GOLD_SCORE = [
    ("as_of_week_end", "DATE", "Sunday closing the digest week"),
    ("iso_week", "STRING", "ISO week of the digest"),
    ("window_start", "DATE", "First day of the rolling window"),
    ("golden_channel_id", "STRING", "Golden channel"),
    ("channel_name", "STRING", "Golden channel name"),
    ("channel_type", "STRING", "Channel type"),
    ("region", "STRING", "Commercial region"),
    ("sub_region", "STRING", "Commercial sub-region"),
    ("country", "STRING", "Country ISO alpha-2"),
    ("country_name", "STRING", "Country name"),
    ("lifecycle_status", "STRING", "MDM lifecycle status"),
    ("is_active", "BOOLEAN", "MDM lifecycle ACTIVE"),
    ("legal_status_asof", "STRING", "MDM legal status in force at the as-of date"),
    ("net_usd", "DECIMAL(18,2)", "Rolling-window net revenue USD"),
    ("invoice_usd", "DECIMAL(18,2)", "Rolling-window invoiced USD"),
    ("credit_usd", "DECIMAL(18,2)", "Rolling-window credit memos USD (positive)"),
    ("week_net_usd", "DECIMAL(18,2)", "Net revenue USD in the as-of week"),
    ("line_count", "INT", "Revenue lines in the window"),
    ("last_doc_date", "DATE", "Most recent revenue document in the window"),
    ("source_systems", "STRING", "ERPs holding a customer record for the channel"),
    ("rank_in_region", "INT", "Rank by rolling net revenue within the region among channels with positive net revenue"),
    ("selling_channels_in_region", "INT", "Channels with positive rolling net revenue in the region"),
    ("contract_id", "STRING", "Contract in force at the as-of date (else the latest one)"),
    ("contract_type", "STRING", "Agreement type"),
    ("contract_end_date", "DATE", "End date of that contract"),
    ("days_to_end", "INT", "contract_end_date − as-of date (negative = expired)"),
    ("auto_renew", "BOOLEAN", "Contract renews automatically"),
    ("contract_status", "STRING", "Current contract status"),
    ("renewal_signed", "BOOLEAN", "A successor contract was signed on or before the as-of date"),
    ("expired_selling_usd", "DECIMAL(18,2)", "Revenue invoiced after the last contract expired, no contract in force"),
    ("open_case_count", "INT", "Compliance cases open at the as-of date"),
    ("max_case_severity", "STRING", "Highest severity among open cases"),
    ("case_types", "STRING", "Open case categories (restricted detail in the app)"),
    ("case_ids", "STRING", "Open case ids"),
    ("restricts_sales", "BOOLEAN", "Any open case restricts new sales"),
    ("blocked_invoiced_usd", "DECIMAL(18,2)", "Revenue invoiced on/after an MDM legal BLOCK (block not propagated to the ERP)"),
]
GOLD_FACTS = [
    ("as_of_week_end", "DATE", "Sunday closing the digest week"),
    ("iso_week", "STRING", "ISO week of the digest"),
    ("section", "STRING", "TOP, BOTTOM, ZERO_NEGATIVE, CONTRACT or COMPLIANCE"),
    ("flag", "STRING", "ZERO, NEGATIVE, EXPIRING, EXPIRED_SELLING, OPEN_CASE, LEGAL_REVIEW or MDM_BLOCK_NOT_IN_ERP"),
    ("region", "STRING", "Commercial region"),
    ("sub_region", "STRING", "Commercial sub-region"),
    ("country", "STRING", "Country ISO alpha-2"),
    ("country_name", "STRING", "Country name"),
    ("golden_channel_id", "STRING", "Golden channel"),
    ("channel_name", "STRING", "Golden channel name"),
    ("channel_type", "STRING", "Channel type"),
    ("rank_in_region", "INT", "Rank in region by rolling net revenue (positive net revenue only)"),
    ("net_usd", "DECIMAL(18,2)", "Rolling-window net revenue USD"),
    ("week_net_usd", "DECIMAL(18,2)", "As-of-week net revenue USD"),
    ("invoice_usd", "DECIMAL(18,2)", "Rolling-window invoiced USD"),
    ("credit_usd", "DECIMAL(18,2)", "Rolling-window credit memos USD"),
    ("source_systems", "STRING", "ERPs holding a customer record for the channel"),
    ("contract_id", "STRING", "Contract concerned"),
    ("contract_type", "STRING", "Agreement type"),
    ("contract_end_date", "DATE", "Contract end date"),
    ("days_to_end", "INT", "Days from the as-of date to the contract end"),
    ("auto_renew", "BOOLEAN", "Auto-renewing contract"),
    ("contract_status", "STRING", "Contract status"),
    ("open_case_count", "INT", "Open compliance cases"),
    ("max_case_severity", "STRING", "Highest open case severity"),
    ("case_types", "STRING", "Open case categories"),
    ("restricts_sales", "BOOLEAN", "An open case restricts new sales"),
    ("legal_status_asof", "STRING", "MDM legal status at the as-of date"),
    ("blocked_invoiced_usd", "DECIMAL(18,2)", "Revenue invoiced after an MDM block"),
    ("detail", "STRING", "Plain-language explanation of the fact"),
]
GOLD_DQ = [
    ("check_id", "STRING", "Check id"),
    ("layer", "STRING", "bronze, silver or gold"),
    ("table_name", "STRING", "Table checked"),
    ("rule", "STRING", "Rule description"),
    ("status", "STRING", "PASS, WARN or FAIL"),
    ("failed_rows", "INT", "Rows violating the rule"),
    ("detail", "STRING", "Explanation"),
    ("as_of_week_end", "DATE", "Digest week of the run"),
    ("checked_at", "TIMESTAMP", "Check timestamp (UTC)"),
]

TABLE_SPECS: dict[str, tuple[str, list[tuple[str, str, str]]]] = {
    "silver_channel": ("Conformed golden selling channels: MDM golden record + region hierarchy + ERP crosswalk coverage. "
                       "One row per golden channel; Americas, EEMEA and APAC.", SILVER_CHANNEL),
    "silver_channel_contract": ("Conformed channel contracts from the Global MDM contract master.", SILVER_CONTRACT),
    "silver_compliance_case": ("Conformed legal & compliance cases from the Global MDM box.", SILVER_CASE),
    "silver_revenue_line": ("Conformed revenue lines from Oracle NetSuite and Dynamics 365 F&O resolved to golden channels "
                            "through the MDM crosswalk; signed revenue (+ invoice, − credit memo) converted to USD at MDM "
                            "month-average rates. Voided, intercompany and unmapped lines are excluded (see silver_dq_exception).",
                            SILVER_LINE),
    "silver_dq_exception": ("Source revenue lines excluded from silver_revenue_line and why.", SILVER_EXC),
    "gold_channel_weekly_revenue": ("Weekly channel revenue: golden channel × ISO week net revenue in USD (all weeks).", GOLD_WEEKLY),
    "gold_channel_scorecard": ("Channel scorecard as of the latest weekly update: rolling 13-week revenue, rank in region, "
                               "contract and compliance position. One row per golden channel.", GOLD_SCORE),
    "gold_weekly_update_facts": ("The weekly Division Head update as rows: top / bottom selling channels per region, active "
                                 "channels with zero or negative sales, expiring contracts and legal/compliance issues.", GOLD_FACTS),
    "gold_dq_check_result": ("Data-quality checks of the last weekly pipeline run.", GOLD_DQ),
}

NS_LINE_MAP = ("CASE l.`class` WHEN 'Trauma & Extremities' THEN 'Trauma & Extremities' ELSE l.`class` END")
D365_LINE_MAP = ("CASE split(l.DEFAULTDIMENSIONDISPLAYVALUE, '-')[2] WHEN 'KNEES' THEN 'Knees' WHEN 'HIPS' THEN 'Hips' "
                 "WHEN 'TRAUMAEXTREMITIES' THEN 'Trauma & Extremities' WHEN 'ROBOTICS' THEN 'Robotics' WHEN 'SPINE' THEN 'Spine' "
                 "WHEN 'INSTRUMENTS' THEN 'Instruments' WHEN 'ENDOSCOPY' THEN 'Endoscopy' WHEN 'MEDICAL' THEN 'Medical' "
                 "WHEN 'NEUROVASCULAR' THEN 'Neurovascular' ELSE initcap(split(l.DEFAULTDIMENSIONDISPLAYVALUE, '-')[2]) END")


def mapped_lines_cte(fq: str) -> str:
    """All source item lines (both ERPs) with crosswalk + FX lookups and the exclusion reason (NULL = revenue)."""
    return f"""
ns AS (
  SELECT 'NETSUITE' AS source_system,
         concat('NS-', CAST(t.id AS STRING), '-', CAST(l.id AS STRING)) AS line_id,
         t.tranid AS source_doc,
         CASE WHEN t.type = 'CustCred' THEN 'CREDIT_MEMO' ELSE 'INVOICE' END AS doc_type,
         t.trandate AS doc_date,
         CAST(t.entity AS STRING) AS source_customer_key,
         CAST(t.subsidiary AS STRING) AS source_legal_entity,
         l.item AS item_code, l.memo AS item_description, l.department AS franchise,
         {NS_LINE_MAP} AS product_line,
         CAST(-l.quantity AS DECIMAL(18,2)) AS quantity,
         t.currency AS currency,
         CAST(-l.foreignamount AS DECIMAL(18,2)) AS amount_local,
         t.voided = 'T' AS is_voided,
         coalesce(c.category = 'Intercompany', false) AS is_intercompany
  FROM {fq}.bronze_netsuite_transaction t
  JOIN {fq}.bronze_netsuite_transactionline l ON l.transaction = t.id
  LEFT JOIN {fq}.bronze_netsuite_customer c ON c.id = t.entity
  WHERE l.mainline = 'F' AND l.taxline = 'F' AND t.type IN ('CustInvc', 'CustCred')
),
dx AS (
  SELECT 'D365' AS source_system,
         concat('DX-', j.DATAAREAID, '-', j.INVOICEID, '-', CAST(CAST(l.LINENUM AS INT) AS STRING)) AS line_id,
         j.INVOICEID AS source_doc,
         CASE WHEN l.LINEAMOUNT < 0 THEN 'CREDIT_MEMO' ELSE 'INVOICE' END AS doc_type,
         j.INVOICEDATE AS doc_date,
         concat(j.DATAAREAID, '|', j.INVOICEACCOUNT) AS source_customer_key,
         j.DATAAREAID AS source_legal_entity,
         l.ITEMID AS item_code, l.NAME AS item_description,
         CASE split(l.DEFAULTDIMENSIONDISPLAYVALUE, '-')[1] WHEN 'ORTHO' THEN 'Orthopaedics' WHEN 'MEDSURG' THEN 'MedSurg'
              WHEN 'NEURO' THEN 'Neurotechnology' END AS franchise,
         {D365_LINE_MAP} AS product_line,
         CAST(l.QTY AS DECIMAL(18,2)) AS quantity,
         j.CURRENCYCODE AS currency,
         CAST(l.LINEAMOUNT AS DECIMAL(18,2)) AS amount_local,
         false AS is_voided,
         coalesce(ct.CUSTGROUP = 'IC', false) AS is_intercompany
  FROM {fq}.bronze_d365_custinvoicejour j
  JOIN {fq}.bronze_d365_custinvoicetrans l ON l.INVOICEID = j.INVOICEID AND l.DATAAREAID = j.DATAAREAID
  LEFT JOIN {fq}.bronze_d365_custtable ct ON ct.ACCOUNTNUM = j.INVOICEACCOUNT AND ct.DATAAREAID = j.DATAAREAID
),
u AS (SELECT * FROM ns UNION ALL SELECT * FROM dx),
mx AS (
  SELECT u.*, x.golden_channel_id, x.match_method, fx.rate_to_usd,
         ROW_NUMBER() OVER (PARTITION BY u.line_id ORDER BY x.effective_from DESC NULLS LAST) AS rn
  FROM u
  LEFT JOIN {fq}.bronze_mdm_xref x
         ON x.source_system = u.source_system AND x.source_key = u.source_customer_key
        AND u.doc_date >= x.effective_from AND (x.effective_to IS NULL OR u.doc_date <= x.effective_to)
  LEFT JOIN {fq}.bronze_mdm_fx_rate fx ON fx.currency_code = u.currency AND fx.rate_month = trunc(u.doc_date, 'MM')
),
m AS (
  SELECT mx.*,
         CASE WHEN is_voided THEN 'VOIDED'
              WHEN is_intercompany THEN 'INTERCOMPANY'
              WHEN golden_channel_id IS NULL THEN 'UNMAPPED_CUSTOMER'
              WHEN rate_to_usd IS NULL THEN 'MISSING_FX' END AS exclusion
  FROM mx WHERE rn = 1
)"""


def silver_statements(fq: str) -> list[str]:
    out: list[str] = []
    # silver_channel
    out.append(_create(fq, "silver_channel", *TABLE_SPECS["silver_channel"]))
    out.append(_insert(fq, "silver_channel", SILVER_CHANNEL, f"""
SELECT g.golden_channel_id, g.golden_name, g.channel_type, g.country_iso2, h.country_name, h.sub_region, h.region,
       g.lifecycle_status, g.lifecycle_status = 'ACTIVE', g.legal_status, g.legal_status_since, g.compliance_tier,
       g.survivorship_source, g.survivorship_rule, g.data_steward, g.record_version,
       concat_ws(',', array_sort(collect_set(x.source_system))), CAST(count(x.xref_id) AS INT)
FROM {fq}.bronze_mdm_channel_golden g
LEFT JOIN {fq}.bronze_mdm_region_hierarchy h ON h.country_iso2 = g.country_iso2
LEFT JOIN {fq}.bronze_mdm_xref x ON x.golden_channel_id = g.golden_channel_id
GROUP BY ALL"""))
    # contracts
    out.append(_create(fq, "silver_channel_contract", *TABLE_SPECS["silver_channel_contract"]))
    out.append(_insert(fq, "silver_channel_contract", SILVER_CONTRACT, f"""
SELECT contract_id, golden_channel_id, contract_type, franchise_scope, signed_date, start_date, end_date,
       auto_renew = 'Y', notice_period_days, contract_status, contract_owner, annual_commitment_usd,
       CAST(datediff(end_date, start_date) AS INT)
FROM {fq}.bronze_mdm_contract"""))
    # compliance
    out.append(_create(fq, "silver_compliance_case", *TABLE_SPECS["silver_compliance_case"]))
    out.append(_insert(fq, "silver_compliance_case", SILVER_CASE, f"""
SELECT case_id, golden_channel_id, case_type, severity,
       CASE severity WHEN 'HIGH' THEN 3 WHEN 'MEDIUM' THEN 2 ELSE 1 END, case_status, case_status <> 'CLOSED',
       opened_date, target_close_date, closed_date, owner_function, restricts_sales = 'Y', summary
FROM {fq}.bronze_mdm_compliance_case"""))
    # revenue lines
    out.append(_create(fq, "silver_revenue_line", *TABLE_SPECS["silver_revenue_line"]))
    out.append(_insert(fq, "silver_revenue_line", SILVER_LINE, f"""
WITH {mapped_lines_cte(fq)}
SELECT m.line_id, m.source_system, m.source_doc, m.doc_type, m.doc_date, date_trunc('WEEK', m.doc_date),
       concat(CAST(extract(YEAROFWEEK FROM m.doc_date) AS STRING), '-W', lpad(CAST(weekofyear(m.doc_date) AS STRING), 2, '0')),
       m.golden_channel_id, c.region, m.source_customer_key, m.source_legal_entity, m.item_code, m.item_description,
       m.franchise, m.product_line, m.quantity, m.currency, m.amount_local, CAST(m.rate_to_usd AS DECIMAL(18,8)),
       CAST(round(m.amount_local * m.rate_to_usd, 2) AS DECIMAL(18,2)), m.match_method
FROM m LEFT JOIN {fq}.silver_channel c ON c.golden_channel_id = m.golden_channel_id
WHERE m.exclusion IS NULL"""))
    out.append(_create(fq, "silver_dq_exception", *TABLE_SPECS["silver_dq_exception"]))
    out.append(_insert(fq, "silver_dq_exception", SILVER_EXC, f"""
WITH {mapped_lines_cte(fq)}
SELECT line_id, source_system, source_doc, doc_date, source_customer_key, exclusion, currency, amount_local,
       CAST(round(amount_local * rate_to_usd, 2) AS DECIMAL(18,2)),
       CASE exclusion
         WHEN 'VOIDED' THEN concat('Voided document ', source_doc, ' is not revenue')
         WHEN 'INTERCOMPANY' THEN concat('Intercompany sale ', source_doc, ' eliminated from channel revenue')
         WHEN 'UNMAPPED_CUSTOMER' THEN concat('Customer ', source_customer_key, ' has no MDM crosswalk entry; revenue held as unassigned until stewarded')
         ELSE concat('No MDM FX rate for ', currency, ' in ', date_format(doc_date, 'yyyy-MM')) END
FROM m WHERE exclusion IS NOT NULL"""))
    return out


def gold_statements(fq: str, p: DigestParams) -> list[str]:
    p.validate()
    asof = f"DATE'{p.as_of.isoformat()}'"
    wstart = f"DATE'{p.window_start.isoformat()}'"
    weekstart = f"DATE'{p.week_start.isoformat()}'"
    out: list[str] = []
    out.append(_create(fq, "gold_channel_weekly_revenue", *TABLE_SPECS["gold_channel_weekly_revenue"]))
    out.append(_insert(fq, "gold_channel_weekly_revenue", GOLD_WEEKLY, f"""
SELECT l.golden_channel_id, c.channel_name, c.channel_type, c.region, c.sub_region, c.country, l.week_start, l.iso_week,
       CAST(sum(l.amount_usd) AS DECIMAL(18,2)),
       CAST(sum(CASE WHEN l.doc_type = 'INVOICE' THEN l.amount_usd ELSE 0 END) AS DECIMAL(18,2)),
       CAST(-sum(CASE WHEN l.doc_type = 'CREDIT_MEMO' THEN l.amount_usd ELSE 0 END) AS DECIMAL(18,2)),
       CAST(count(*) AS INT), concat_ws(',', array_sort(collect_set(l.source_system)))
FROM {fq}.silver_revenue_line l JOIN {fq}.silver_channel c ON c.golden_channel_id = l.golden_channel_id
GROUP BY ALL"""))

    out.append(_create(fq, "gold_channel_scorecard", *TABLE_SPECS["gold_channel_scorecard"]))
    out.append(_insert(fq, "gold_channel_scorecard", GOLD_SCORE, f"""
WITH rev AS (
  SELECT golden_channel_id,
         sum(amount_usd) AS net_usd,
         sum(CASE WHEN doc_type = 'INVOICE' THEN amount_usd ELSE 0 END) AS invoice_usd,
         -sum(CASE WHEN doc_type = 'CREDIT_MEMO' THEN amount_usd ELSE 0 END) AS credit_usd,
         sum(CASE WHEN doc_date >= {weekstart} THEN amount_usd ELSE 0 END) AS week_net_usd,
         count(*) AS line_count, max(doc_date) AS last_doc_date
  FROM {fq}.silver_revenue_line WHERE doc_date BETWEEN {wstart} AND {asof}
  GROUP BY golden_channel_id
),
ctr_ranked AS (
  SELECT k.*,
         (k.start_date <= {asof} AND k.end_date >= {asof} AND k.contract_status NOT IN ('TERMINATED', 'PENDING')
          AND (k.signed_date IS NULL OR k.signed_date <= {asof})) AS in_force,
         EXISTS (SELECT 1 FROM {fq}.silver_channel_contract s2 WHERE s2.golden_channel_id = k.golden_channel_id
                 AND s2.start_date > k.start_date AND s2.signed_date <= {asof}) AS successor_signed
  FROM {fq}.silver_channel_contract k
  WHERE k.contract_status <> 'PENDING' AND (k.signed_date IS NULL OR k.signed_date <= {asof})
),
ctr AS (
  SELECT * FROM (
    SELECT c.*, ROW_NUMBER() OVER (PARTITION BY golden_channel_id ORDER BY in_force DESC, end_date DESC) AS rk
    FROM ctr_ranked c) WHERE rk = 1
),
expired_sales AS (
  SELECT ctr.golden_channel_id, sum(l.amount_usd) AS usd
  FROM ctr JOIN {fq}.silver_revenue_line l ON l.golden_channel_id = ctr.golden_channel_id
  WHERE NOT ctr.in_force AND ctr.end_date < {asof} AND l.doc_date > ctr.end_date AND l.doc_date BETWEEN {wstart} AND {asof}
  GROUP BY ctr.golden_channel_id
),
cases AS (
  SELECT golden_channel_id, count(*) AS open_case_count,
         CASE max(severity_rank) WHEN 3 THEN 'HIGH' WHEN 2 THEN 'MEDIUM' WHEN 1 THEN 'LOW' END AS max_case_severity,
         concat_ws('; ', array_sort(collect_set(case_type))) AS case_types,
         concat_ws(',', array_sort(collect_set(case_id))) AS case_ids,
         max(restricts_sales) AS restricts_sales
  FROM {fq}.silver_compliance_case
  WHERE opened_date <= {asof} AND (closed_date IS NULL OR closed_date > {asof})
  GROUP BY golden_channel_id
),
blocked AS (
  SELECT c.golden_channel_id, sum(l.amount_usd) AS usd
  FROM {fq}.silver_channel c JOIN {fq}.silver_revenue_line l ON l.golden_channel_id = c.golden_channel_id
  WHERE c.legal_status = 'BLOCKED' AND c.legal_status_since <= {asof} AND l.doc_date >= c.legal_status_since
    AND l.doc_date BETWEEN {wstart} AND {asof} AND l.doc_type = 'INVOICE'
  GROUP BY c.golden_channel_id
),
base AS (
  SELECT c.*, coalesce(r.net_usd, 0) AS net_usd, coalesce(r.invoice_usd, 0) AS invoice_usd,
         coalesce(r.credit_usd, 0) AS credit_usd, coalesce(r.week_net_usd, 0) AS week_net_usd,
         coalesce(r.line_count, 0) AS line_count, r.last_doc_date,
         CASE WHEN c.legal_status_since <= {asof} THEN c.legal_status ELSE 'CLEAR' END AS legal_status_asof
  FROM {fq}.silver_channel c LEFT JOIN rev r ON r.golden_channel_id = c.golden_channel_id
)
SELECT {asof}, {q(p.iso_week)}, {wstart}, b.golden_channel_id, b.channel_name, b.channel_type, b.region, b.sub_region,
       b.country, b.country_name, b.lifecycle_status, b.is_active, b.legal_status_asof,
       CAST(b.net_usd AS DECIMAL(18,2)), CAST(b.invoice_usd AS DECIMAL(18,2)), CAST(b.credit_usd AS DECIMAL(18,2)),
       CAST(b.week_net_usd AS DECIMAL(18,2)), CAST(b.line_count AS INT), b.last_doc_date, b.source_systems,
       CAST(CASE WHEN b.net_usd > 0 THEN rank() OVER (PARTITION BY b.region ORDER BY CASE WHEN b.net_usd > 0 THEN b.net_usd END DESC NULLS LAST) END AS INT),
       CAST(sum(CASE WHEN b.net_usd > 0 THEN 1 ELSE 0 END) OVER (PARTITION BY b.region) AS INT),
       k.contract_id, k.contract_type, k.end_date, CAST(datediff(k.end_date, {asof}) AS INT), k.auto_renew,
       k.contract_status, coalesce(k.successor_signed, false),
       CAST(coalesce(e.usd, 0) AS DECIMAL(18,2)),
       CAST(coalesce(cs.open_case_count, 0) AS INT), cs.max_case_severity, cs.case_types, cs.case_ids,
       coalesce(cs.restricts_sales, false), CAST(coalesce(bl.usd, 0) AS DECIMAL(18,2))
FROM base b
LEFT JOIN ctr k ON k.golden_channel_id = b.golden_channel_id
LEFT JOIN expired_sales e ON e.golden_channel_id = b.golden_channel_id
LEFT JOIN cases cs ON cs.golden_channel_id = b.golden_channel_id
LEFT JOIN blocked bl ON bl.golden_channel_id = b.golden_channel_id"""))

    cols = ", ".join(c[0] for c in GOLD_FACTS if c[0] not in ("section", "flag", "detail", "rank_in_region"))
    common = ("as_of_week_end, iso_week, {section} AS section, {flag} AS flag, region, sub_region, country, country_name, "
              "golden_channel_id, channel_name, channel_type, rank_in_region, net_usd, week_net_usd, invoice_usd, credit_usd, "
              "source_systems, contract_id, contract_type, contract_end_date, days_to_end, auto_renew, contract_status, "
              "open_case_count, max_case_severity, case_types, restricts_sales, legal_status_asof, blocked_invoiced_usd, "
              "{detail} AS detail")
    usd = "concat('$', format_number(CAST(net_usd AS DOUBLE), 0))"
    del cols
    out.append(_create(fq, "gold_weekly_update_facts", *TABLE_SPECS["gold_weekly_update_facts"]))
    out.append(_insert(fq, "gold_weekly_update_facts", GOLD_FACTS, f"""
WITH s AS (SELECT * FROM {fq}.gold_channel_scorecard),
bottom AS (
  SELECT * FROM (
    SELECT s.*, ROW_NUMBER() OVER (PARTITION BY region ORDER BY net_usd ASC, golden_channel_id) AS rb
    FROM s WHERE rank_in_region > {p.top_n}) WHERE rb <= {p.bottom_n}
)
SELECT {common.format(section="'TOP'", flag="CAST(NULL AS STRING)",
                      detail=f"concat('#', rank_in_region, ' in ', region, ' · ', {usd}, ' rolling {p.rolling_weeks}-week net revenue')")}
FROM s WHERE rank_in_region <= {p.top_n}
UNION ALL
SELECT {common.format(section="'BOTTOM'", flag="CAST(NULL AS STRING)",
                      detail=f"concat('#', rank_in_region, ' of ', selling_channels_in_region, ' selling channels in ', region, ' · ', {usd})")}
FROM bottom
UNION ALL
SELECT {common.format(section="'ZERO_NEGATIVE'", flag="CASE WHEN net_usd < 0 THEN 'NEGATIVE' ELSE 'ZERO' END",
                      detail=("CASE WHEN net_usd < 0 THEN concat('Credit memos $', format_number(CAST(credit_usd AS DOUBLE), 0), "
                              "' exceed invoices $', format_number(CAST(invoice_usd AS DOUBLE), 0)) "
                              "WHEN line_count = 0 THEN 'Active channel with no invoices in the rolling window' "
                              "ELSE 'Invoices fully offset by credit memos' END"))}
FROM s WHERE is_active AND net_usd <= 0
UNION ALL
SELECT {common.format(section="'CONTRACT'", flag="CASE WHEN expired_selling_usd > 0 THEN 'EXPIRED_SELLING' ELSE 'EXPIRING' END",
                      detail=("CASE WHEN expired_selling_usd > 0 THEN concat(contract_type, ' expired ', CAST(contract_end_date AS STRING), "
                              "' — $', format_number(CAST(expired_selling_usd AS DOUBLE), 0), ' invoiced since without a contract in force') "
                              "ELSE concat(contract_type, ' ends ', CAST(contract_end_date AS STRING), ' (', days_to_end, ' days)', "
                              "CASE WHEN auto_renew THEN ' · auto-renews' WHEN contract_status = 'IN_RENEWAL' THEN ' · renewal in negotiation' "
                              "ELSE ' · no renewal in place' END) END"))}
FROM s WHERE lifecycle_status <> 'INACTIVE' AND (
      (days_to_end BETWEEN 0 AND {p.contract_horizon_days} AND NOT renewal_signed) OR expired_selling_usd > 0)
UNION ALL
SELECT {common.format(section="'COMPLIANCE'",
                      flag="CASE WHEN blocked_invoiced_usd > 0 THEN 'MDM_BLOCK_NOT_IN_ERP' WHEN open_case_count > 0 THEN 'OPEN_CASE' ELSE 'LEGAL_REVIEW' END",
                      detail=("CASE WHEN blocked_invoiced_usd > 0 THEN concat('Legal status BLOCKED in MDM but $', "
                              "format_number(CAST(blocked_invoiced_usd AS DOUBLE), 0), ' invoiced since the block — block not propagated to the ERP') "
                              "WHEN open_case_count > 0 THEN concat(open_case_count, ' open case(s), highest severity ', max_case_severity, "
                              "CASE WHEN restricts_sales THEN ' · new orders need Compliance pre-approval' ELSE '' END) "
                              "ELSE concat('Legal status ', legal_status_asof) END"))}
FROM s WHERE open_case_count > 0 OR legal_status_asof IN ('UNDER_REVIEW', 'BLOCKED')"""))
    return out


def dq_statements(fq: str, p: DigestParams) -> list[str]:
    asof = f"DATE'{p.as_of.isoformat()}'"
    checks = [
        ("DQ01", "bronze", "bronze_netsuite_transactionline", "Source extract is not empty", "FAIL",
         f"SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM {fq}.bronze_netsuite_transactionline", "NetSuite item lines present"),
        ("DQ02", "bronze", "bronze_d365_custinvoicetrans", "Source extract is not empty", "FAIL",
         f"SELECT CASE WHEN count(*) = 0 THEN 1 ELSE 0 END FROM {fq}.bronze_d365_custinvoicetrans", "D365 invoice lines present"),
        ("DQ03", "bronze", "bronze_netsuite_transactionline",
         "NetSuite posting sign: invoice lines negative, credit memo lines positive", "FAIL",
         f"SELECT count(*) FROM {fq}.bronze_netsuite_transaction t JOIN {fq}.bronze_netsuite_transactionline l ON l.transaction = t.id "
         f"WHERE (t.type = 'CustInvc' AND l.foreignamount > 0) OR (t.type = 'CustCred' AND l.foreignamount < 0)",
         "A wrong sign would flip revenue into credits"),
        ("DQ04", "bronze", "bronze_netsuite_transactionline", "netamount = foreignamount × exchangerate (±1 unit)", "WARN",
         f"SELECT count(*) FROM {fq}.bronze_netsuite_transaction t JOIN {fq}.bronze_netsuite_transactionline l ON l.transaction = t.id "
         f"WHERE abs(l.netamount - l.foreignamount * t.exchangerate) > 1", "Subsidiary-currency amounts consistent"),
        ("DQ05", "bronze", "bronze_d365_custinvoicejour", "Header SALESBALANCE = sum(LINEAMOUNT)", "WARN",
         f"SELECT count(*) FROM (SELECT j.INVOICEID, j.DATAAREAID, max(j.SALESBALANCE) AS bal, sum(l.LINEAMOUNT) AS lines "
         f"FROM {fq}.bronze_d365_custinvoicejour j JOIN {fq}.bronze_d365_custinvoicetrans l ON l.INVOICEID = j.INVOICEID AND l.DATAAREAID = j.DATAAREAID "
         f"GROUP BY 1, 2) WHERE abs(bal - lines) > 0.01", "Invoice header and lines agree"),
        ("DQ06", "silver", "silver_dq_exception", "Every revenue line maps to a golden channel (MDM crosswalk)", "WARN",
         f"SELECT count(*) FROM {fq}.silver_dq_exception WHERE reason = 'UNMAPPED_CUSTOMER'",
         "Unmapped source customers are held as unassigned revenue until a steward maps them"),
        ("DQ07", "silver", "silver_dq_exception", "Every document currency has an MDM FX rate for its month", "FAIL",
         f"SELECT count(*) FROM {fq}.silver_dq_exception WHERE reason = 'MISSING_FX'", "No USD conversion possible"),
        ("DQ08", "silver", "silver_dq_exception", "Voided and intercompany documents are excluded", "PASS",
         f"SELECT 0", "Informational: exclusions are listed in silver_dq_exception"),
        ("DQ09", "bronze", "bronze_mdm_xref", "Crosswalk golden ids exist in the golden master", "FAIL",
         f"SELECT count(*) FROM {fq}.bronze_mdm_xref x LEFT ANTI JOIN {fq}.bronze_mdm_channel_golden g ON g.golden_channel_id = x.golden_channel_id",
         "Orphan crosswalk rows"),
        ("DQ10", "bronze", "bronze_mdm_xref", "A source key maps to one golden channel at a time", "FAIL",
         f"SELECT count(*) FROM (SELECT source_system, source_key FROM {fq}.bronze_mdm_xref WHERE effective_to IS NULL "
         f"GROUP BY 1, 2 HAVING count(DISTINCT golden_channel_id) > 1)", "Ambiguous crosswalk"),
        ("DQ11", "bronze", "bronze_mdm_channel_golden", "Golden channel country exists in the region hierarchy", "FAIL",
         f"SELECT count(*) FROM {fq}.bronze_mdm_channel_golden g LEFT ANTI JOIN {fq}.bronze_mdm_region_hierarchy h ON h.country_iso2 = g.country_iso2",
         "Channel cannot be assigned to a region"),
        ("DQ12", "silver", "silver_revenue_line", "Revenue posted on an inactive / retired source customer record", "WARN",
         f"SELECT count(*) FROM {fq}.silver_revenue_line l JOIN {fq}.bronze_netsuite_customer c ON l.source_system = 'NETSUITE' "
         f"AND CAST(c.id AS STRING) = l.source_customer_key WHERE c.isinactive = 'T'",
         "Legacy duplicate record still in use; steward should block it in the ERP"),
        ("DQ13", "bronze", "bronze_mdm_contract", "Contract end date on/after start date", "FAIL",
         f"SELECT count(*) FROM {fq}.bronze_mdm_contract WHERE end_date < start_date", "Invalid contract term"),
        ("DQ14", "silver", "silver_revenue_line", "Silver lines + exceptions reconcile to bronze item lines", "FAIL",
         f"SELECT abs((SELECT count(*) FROM {fq}.bronze_netsuite_transactionline WHERE mainline = 'F' AND taxline = 'F') + "
         f"(SELECT count(*) FROM {fq}.bronze_d365_custinvoicetrans) - (SELECT count(*) FROM {fq}.silver_revenue_line) - "
         f"(SELECT count(*) FROM {fq}.silver_dq_exception))", "No line lost or duplicated in conformance"),
        ("DQ15", "gold", "gold_channel_weekly_revenue", "Gold weekly revenue reconciles to silver USD total", "FAIL",
         f"SELECT CASE WHEN abs((SELECT coalesce(sum(net_usd), 0) FROM {fq}.gold_channel_weekly_revenue) - "
         f"(SELECT coalesce(sum(amount_usd), 0) FROM {fq}.silver_revenue_line)) > 0.05 THEN 1 ELSE 0 END", "Aggregation is lossless"),
        ("DQ16", "silver", "silver_channel", "Every active golden channel has a contract on file", "WARN",
         f"SELECT count(*) FROM {fq}.silver_channel c LEFT ANTI JOIN {fq}.silver_channel_contract k ON k.golden_channel_id = c.golden_channel_id "
         f"WHERE c.is_active", "Active channel without a contract"),
        ("DQ17", "gold", "gold_channel_scorecard", "Revenue invoiced after an MDM legal block", "WARN",
         f"SELECT count(*) FROM {fq}.gold_channel_scorecard WHERE blocked_invoiced_usd > 0",
         "MDM block not propagated to the ERP (alerted as MDM_BLOCK_NOT_IN_ERP)"),
    ]
    selects = []
    for cid, layer, table, rule, sev, sql, detail in checks:
        status = ("'PASS'" if sev == "PASS" else f"CASE WHEN n = 0 THEN 'PASS' ELSE '{sev}' END")
        selects.append(f"SELECT {q(cid)}, {q(layer)}, {q(table)}, {q(rule)}, {status}, CAST(n AS INT), {q(detail)}, {asof}, "
                       f"current_timestamp() FROM (SELECT ({sql}) AS n)")
    return [_create(fq, "gold_dq_check_result", *TABLE_SPECS["gold_dq_check_result"]),
            _insert(fq, "gold_dq_check_result", GOLD_DQ, "\nUNION ALL\n".join(selects))]


def run_pipeline(r: Runner, fq: str, p: DigestParams, log=print) -> None:
    """silver → gold → DQ for one as-of week (idempotent: every table is replaced)."""
    for stage, stmts in (("silver", silver_statements(fq)), ("gold", gold_statements(fq, p)), ("dq", dq_statements(fq, p))):
        for s in stmts:
            r.execute(s)
        log(f"{stage}: {len(stmts)} statements ok")
