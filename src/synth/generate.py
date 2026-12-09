"""Deterministic synthetic bronze data for UC12 — Oracle NetSuite, Microsoft Dynamics 365 F&O and the Global MDM box.

    python src/synth/generate.py --summary            # print row counts + planted scenarios (no workspace calls)
    python src/synth/generate.py --load [--profile P] # (re)create the bronze tables in Unity Catalog via the warehouse

Hard limit: ≤ 100 rows per table (asserted). Seeded RNG → identical output on every run. Native field names follow
the source systems (NetSuite SuiteQL `transaction` / `transactionLine` / `customer` / `subsidiary`; D365 F&O
`CustTable` / `CustInvoiceJour` / `CustInvoiceTrans` as exported by Synapse Link; MDM golden record + crosswalk).

Planted scenarios (all of them surface in the weekly update):
  * cross-ERP duplicates (10 channels billed by NetSuite AND Dynamics, name variants) resolved by the MDM crosswalk,
    plus one intra-NetSuite duplicate (legacy inactive customer record still used on an invoice)
  * NetSuite sign convention: sales lines are credits (negative quantity / foreignamount on invoices)
  * D365 EXCHRATE stored ×100; credit notes as negative QTY / LINEAMOUNT
  * credit memos larger than invoices → 3 channels with negative net revenue (one per region, different weeks)
  * 6 active channels with zero sales in the window (one ages out of the window in W48)
  * contracts expiring ≤ 90 days (auto-renew / in-renewal / neither), one expired contract still invoicing,
    one renewal signed mid-history (resolves a watch item)
  * compliance cases (sanctions match + MDM block not propagated to D365, anti-bribery, licence expiry, DPA, …)
  * DQ exceptions: a voided invoice, two intercompany sales, one D365 account not yet in the MDM crosswalk
  * rank movers: a Mako SmartRobotics order, a consolidated D365 order, large invoices ageing out of the window
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import random
import sys
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from channels import COUNTRIES, FX_BASE, FX_DRIFT, ITEMS, REGION_CHANNELS  # noqa: E402

SEED = 1207
D = dt.date
MAX_ROWS = 100

# ──────────────────────────────────────────────────────────────────────── table spec


@dataclass
class Table:
    name: str
    comment: str
    columns: list[tuple[str, str, str]]  # (name, type, comment)
    rows: list[dict] = field(default_factory=list)

    def add(self, **row) -> dict:
        unknown = set(row) - {c[0] for c in self.columns}
        if unknown:
            raise ValueError(f"{self.name}: unknown columns {unknown}")
        full = {c[0]: row.get(c[0]) for c in self.columns}
        self.rows.append(full)
        return full


def _tables() -> dict[str, Table]:
    T = Table
    return {t.name: t for t in [
        T("bronze_netsuite_subsidiary",
          "Oracle NetSuite subsidiaries (SuiteQL `subsidiary`), raw extract. Legal entities that bill Americas and APAC "
          "channels; the parent also books US export sales to the Middle East.",
          [("id", "INT", "NetSuite internal id of the subsidiary"),
           ("name", "STRING", "Subsidiary name"),
           ("legalname", "STRING", "Registered legal name"),
           ("country", "STRING", "Country of the subsidiary (ISO 3166-1 alpha-2)"),
           ("currency", "STRING", "Base (functional) currency, BUILTIN.DF display value (ISO 4217)"),
           ("parent", "INT", "Internal id of the parent subsidiary (NULL for the root)"),
           ("iselimination", "STRING", "T = elimination subsidiary used for consolidation only"),
           ("isinactive", "STRING", "T = inactive")]),
        T("bronze_netsuite_customer",
          "Oracle NetSuite customers (SuiteQL `customer`) = selling channels / partners, raw extract. Name variants and "
          "a legacy duplicate record are kept as delivered; the Global MDM crosswalk resolves them to golden channels.",
          [("id", "INT", "NetSuite internal id of the customer (source key in the MDM crosswalk)"),
           ("entityid", "STRING", "Customer ID shown in the NetSuite UI"),
           ("companyname", "STRING", "Company name as keyed in NetSuite"),
           ("subsidiary", "INT", "Primary subsidiary internal id"),
           ("category", "STRING", "Customer category: Distributor, Dealer, Agent, GPO, IDN, Tender agent, Intercompany"),
           ("currency", "STRING", "Default transaction currency (ISO 4217)"),
           ("billcountry", "STRING", "Default billing address country (ISO alpha-2)"),
           ("custentity_tax_reg_no", "STRING", "Custom field: tax registration number (masked), used for MDM matching"),
           ("isinactive", "STRING", "T = inactive customer record"),
           ("datecreated", "TIMESTAMP", "Record creation timestamp (UTC)"),
           ("lastmodifieddate", "TIMESTAMP", "Last modification timestamp (UTC)")]),
        T("bronze_netsuite_transaction",
          "Oracle NetSuite transaction headers (SuiteQL `transaction`) for invoices (CustInvc) and credit memos (CustCred), "
          "raw extract incl. voided documents.",
          [("id", "INT", "Transaction internal id"),
           ("tranid", "STRING", "Document number (INV… for invoices, CM… for credit memos)"),
           ("type", "STRING", "Transaction type: CustInvc = invoice, CustCred = credit memo"),
           ("trandate", "DATE", "Transaction (document) date"),
           ("postingperiod", "STRING", "Accounting period display value, e.g. Nov 2026"),
           ("entity", "INT", "Customer internal id (FK bronze_netsuite_customer.id)"),
           ("subsidiary", "INT", "Billing subsidiary internal id (FK bronze_netsuite_subsidiary.id)"),
           ("currency", "STRING", "Transaction currency (ISO 4217)"),
           ("exchangerate", "DECIMAL(18,6)", "Rate from transaction currency to the subsidiary base currency"),
           ("status", "STRING", "Document status display value (Open, Paid In Full, Fully Applied)"),
           ("voided", "STRING", "T = voided document (excluded from revenue)"),
           ("memo", "STRING", "Header memo"),
           ("createddate", "TIMESTAMP", "Created timestamp (UTC)"),
           ("lastmodifieddate", "TIMESTAMP", "Last modified timestamp (UTC)")]),
        T("bronze_netsuite_transactionline",
          "Oracle NetSuite item lines (SuiteQL `transactionLine`, mainline = F, taxline = F), raw extract. NetSuite posts "
          "sales lines as credits: invoice lines carry NEGATIVE quantity and foreignamount, credit memo lines POSITIVE.",
          [("transaction", "INT", "Transaction internal id (FK bronze_netsuite_transaction.id)"),
           ("id", "INT", "Line id within the transaction"),
           ("linesequencenumber", "INT", "Line sequence number"),
           ("mainline", "STRING", "F = item line (header lines are not extracted)"),
           ("taxline", "STRING", "F = not a tax line"),
           ("item", "STRING", "Item (SKU) display value"),
           ("memo", "STRING", "Line description"),
           ("department", "STRING", "Department segment = franchise (Orthopaedics, MedSurg, Neurotechnology)"),
           ("class", "STRING", "Class segment = product line (Knees, Hips, Robotics, Endoscopy, …)"),
           ("quantity", "DECIMAL(18,2)", "Quantity in NetSuite posting sign (negative on invoices)"),
           ("rate", "DECIMAL(18,2)", "Unit price in transaction currency (always positive)"),
           ("foreignamount", "DECIMAL(18,2)", "Line amount in transaction currency, posting sign (negative = sale)"),
           ("netamount", "DECIMAL(18,2)", "Line amount in subsidiary base currency, posting sign")]),
        T("bronze_d365_custtable",
          "Microsoft Dynamics 365 Finance & Operations customer accounts (`CustTable` joined to DirPartyTable name), "
          "exported per legal entity (DATAAREAID) by Synapse Link, raw.",
          [("ACCOUNTNUM", "STRING", "Customer account number (unique per DATAAREAID)"),
           ("DATAAREAID", "STRING", "Legal entity (company) id, e.g. gb01, de01, us02"),
           ("NAME", "STRING", "Organisation name from DirPartyTable as keyed in D365"),
           ("CUSTGROUP", "STRING", "Customer group: DIST, DEAL, AGNT, GPO, IDN, TNDR, IC (intercompany)"),
           ("CURRENCY", "STRING", "Default currency (ISO 4217)"),
           ("COUNTRYREGIONID", "STRING", "Primary address country, ISO 3166-1 alpha-3 (D365 convention)"),
           ("VATNUM", "STRING", "VAT / tax registration number (masked), used for MDM matching"),
           ("BLOCKED", "INT", "CustVendorBlocked enum: 0 = No, 1 = Invoice, 2 = All"),
           ("CREATEDDATETIME", "TIMESTAMP", "Created timestamp (UTC)"),
           ("MODIFIEDDATETIME", "TIMESTAMP", "Modified timestamp (UTC)")]),
        T("bronze_d365_custinvoicejour",
          "Microsoft Dynamics 365 F&O customer invoice journal headers (`CustInvoiceJour`), raw Synapse Link export. "
          "Credit notes are invoices with negative amounts.",
          [("INVOICEID", "STRING", "Invoice number (unique per DATAAREAID)"),
           ("DATAAREAID", "STRING", "Legal entity id"),
           ("INVOICEACCOUNT", "STRING", "Invoice customer account (FK bronze_d365_custtable.ACCOUNTNUM within DATAAREAID)"),
           ("ORDERACCOUNT", "STRING", "Order customer account"),
           ("INVOICEDATE", "DATE", "Invoice date"),
           ("CURRENCYCODE", "STRING", "Invoice currency (ISO 4217)"),
           ("SALESBALANCE", "DECIMAL(18,2)", "Net amount of the lines excl. tax, invoice currency"),
           ("SUMTAX", "DECIMAL(18,2)", "Total tax, invoice currency"),
           ("INVOICEAMOUNT", "DECIMAL(18,2)", "Invoice total incl. tax, invoice currency"),
           ("EXCHRATE", "DECIMAL(18,6)", "Exchange rate to the accounting currency ×100 (D365 convention)"),
           ("SALESID", "STRING", "Sales order id"),
           ("LEDGERVOUCHER", "STRING", "General ledger voucher"),
           ("CREATEDDATETIME", "TIMESTAMP", "Created timestamp (UTC)")]),
        T("bronze_d365_custinvoicetrans",
          "Microsoft Dynamics 365 F&O customer invoice lines (`CustInvoiceTrans`), raw Synapse Link export. Credit-note "
          "lines carry negative QTY and LINEAMOUNT.",
          [("INVOICEID", "STRING", "Invoice number (FK bronze_d365_custinvoicejour.INVOICEID within DATAAREAID)"),
           ("DATAAREAID", "STRING", "Legal entity id"),
           ("LINENUM", "DECIMAL(18,2)", "Line number (real, D365 convention)"),
           ("ITEMID", "STRING", "Item number (SKU)"),
           ("NAME", "STRING", "Line description"),
           ("QTY", "DECIMAL(18,2)", "Invoiced quantity (negative on credit notes)"),
           ("SALESPRICE", "DECIMAL(18,2)", "Unit price, invoice currency"),
           ("LINEAMOUNT", "DECIMAL(18,2)", "Line net amount, invoice currency (negative on credit notes)"),
           ("CURRENCYCODE", "STRING", "Line currency (ISO 4217)"),
           ("INVOICEDATE", "DATE", "Invoice date"),
           ("DEFAULTDIMENSIONDISPLAYVALUE", "STRING", "Financial dimensions BusinessUnit-Franchise-ProductLine"),
           ("SALESID", "STRING", "Sales order id")]),
        T("bronze_mdm_channel_golden",
          "Global MDM box: golden channel master (one surviving record per real-world selling channel) with lifecycle, "
          "legal and compliance status, survivorship metadata and stewardship. System of record for channel identity.",
          [("golden_channel_id", "STRING", "Golden channel id (GCH-####), the enterprise key for a selling channel"),
           ("golden_name", "STRING", "Surviving (cleansed) legal name"),
           ("channel_type", "STRING", "Distributor, Dealer, Agent, GPO, IDN or Tender agent"),
           ("country_iso2", "STRING", "Country of registration (FK bronze_mdm_region_hierarchy.country_iso2)"),
           ("lifecycle_status", "STRING", "ACTIVE, ONBOARDING or INACTIVE"),
           ("legal_status", "STRING", "CLEAR, UNDER_REVIEW or BLOCKED (BLOCKED = no new orders/invoices allowed)"),
           ("legal_status_since", "DATE", "Date the current legal status took effect"),
           ("compliance_tier", "STRING", "STANDARD or ENHANCED (enhanced third-party due diligence)"),
           ("duns_number", "STRING", "D-U-N-S number used for matching"),
           ("tax_registration", "STRING", "Tax registration number (masked)"),
           ("survivorship_source", "STRING", "Source system that won survivorship for name/address: NETSUITE, D365 or STEWARD"),
           ("survivorship_rule", "STRING", "Survivorship rule applied"),
           ("data_steward", "STRING", "Stewardship team accountable for the record"),
           ("record_version", "INT", "Golden record version (increments on every stewarded change)"),
           ("created_at", "TIMESTAMP", "Golden record creation timestamp (UTC)"),
           ("last_stewarded_at", "TIMESTAMP", "Last steward action (UTC)")]),
        T("bronze_mdm_xref",
          "Global MDM box: source-system crosswalk. Maps every ERP customer record (NetSuite customer id / D365 "
          "DATAAREAID|ACCOUNTNUM) to its golden channel, with match method, score and effective dates.",
          [("xref_id", "STRING", "Crosswalk row id"),
           ("golden_channel_id", "STRING", "Golden channel (FK bronze_mdm_channel_golden.golden_channel_id)"),
           ("source_system", "STRING", "NETSUITE or D365"),
           ("source_instance", "STRING", "Source instance id"),
           ("source_entity", "STRING", "Source object (customer / CustTable)"),
           ("source_key", "STRING", "Source natural key: NetSuite customer internal id, or D365 DATAAREAID|ACCOUNTNUM"),
           ("source_name", "STRING", "Name as keyed in the source (before survivorship)"),
           ("source_legal_entity", "STRING", "Billing subsidiary id (NetSuite) or DATAAREAID (D365)"),
           ("match_method", "STRING", "DUNS_EXACT, TAX_ID_EXACT, FUZZY_NAME_ADDRESS or STEWARD_MANUAL"),
           ("match_score", "DECIMAL(5,2)", "Match confidence 0–100"),
           ("is_survivor", "STRING", "Y = this source record won survivorship"),
           ("xref_status", "STRING", "ACTIVE or RETIRED (merged legacy record)"),
           ("effective_from", "DATE", "Crosswalk valid from"),
           ("effective_to", "DATE", "Crosswalk valid to (NULL = open)")]),
        T("bronze_mdm_region_hierarchy",
          "Global MDM box: commercial region hierarchy country → sub-region → region (Americas, EEMEA, APAC) with "
          "ISO alpha-2 and alpha-3 codes.",
          [("country_iso2", "STRING", "ISO 3166-1 alpha-2 country code"),
           ("country_iso3", "STRING", "ISO 3166-1 alpha-3 country code (Dynamics 365 uses alpha-3)"),
           ("country_name", "STRING", "Country name"),
           ("sub_region", "STRING", "Commercial sub-region"),
           ("region", "STRING", "Commercial region: Americas, EEMEA or APAC"),
           ("region_code", "STRING", "Short region code (AMER, EEMEA, APAC)"),
           ("default_currency", "STRING", "Default invoicing currency for the country"),
           ("effective_from", "DATE", "Hierarchy version valid from")]),
        T("bronze_mdm_contract",
          "Global MDM box: channel contract master (distribution, dealer, agency, GPO and tender agreements) with start / "
          "end dates, renewal terms and status.",
          [("contract_id", "STRING", "Contract id"),
           ("golden_channel_id", "STRING", "Contracted golden channel (FK bronze_mdm_channel_golden)"),
           ("contract_type", "STRING", "Distribution Agreement, Dealer Agreement, Agency Agreement, GPO Pricing Agreement, Tender Framework"),
           ("franchise_scope", "STRING", "Franchises covered (All, Orthopaedics, MedSurg, Neurotechnology)"),
           ("signed_date", "DATE", "Date the contract was countersigned"),
           ("start_date", "DATE", "Contract start date"),
           ("end_date", "DATE", "Contract end date"),
           ("auto_renew", "STRING", "Y = renews automatically unless notice is given"),
           ("notice_period_days", "INT", "Notice period for non-renewal (days)"),
           ("contract_status", "STRING", "ACTIVE, IN_RENEWAL, EXPIRED, TERMINATED or PENDING"),
           ("contract_owner", "STRING", "Owning commercial / legal team"),
           ("annual_commitment_usd", "DECIMAL(18,2)", "Contracted annual purchase commitment (USD)")]),
        T("bronze_mdm_compliance_case",
          "Global MDM box: legal & compliance cases attached to golden channels (third-party due diligence, sanctions "
          "screening, anti-bribery, regulatory licences, data protection, litigation).",
          [("case_id", "STRING", "Compliance case id"),
           ("golden_channel_id", "STRING", "Channel concerned (FK bronze_mdm_channel_golden)"),
           ("case_type", "STRING", "Case category"),
           ("severity", "STRING", "HIGH, MEDIUM or LOW"),
           ("case_status", "STRING", "OPEN, UNDER_REVIEW, REMEDIATION or CLOSED"),
           ("opened_date", "DATE", "Date the case was opened"),
           ("target_close_date", "DATE", "Target close date"),
           ("closed_date", "DATE", "Date closed (NULL while open)"),
           ("owner_function", "STRING", "Owning function: Legal, Compliance, Regulatory Affairs, Trade Compliance"),
           ("restricts_sales", "STRING", "Y = new orders require Compliance pre-approval while open"),
           ("summary", "STRING", "Case summary (restricted: Compliance, Legal and the Division Head only)")]),
        T("bronze_mdm_fx_rate",
          "Global MDM box (reference data): month-average FX rates to USD published by Treasury, used for group "
          "reporting of channel revenue.",
          [("currency_code", "STRING", "ISO 4217 currency"),
           ("rate_month", "DATE", "First day of the month the rate applies to"),
           ("rate_to_usd", "DECIMAL(18,8)", "USD per 1 unit of currency (month average)"),
           ("rate_type", "STRING", "MONTH_AVG"),
           ("source", "STRING", "Publishing source")]),
    ]}


# ──────────────────────────────────────────────────────────────────────── helpers

NS_SUBSIDIARIES = [
    (1, "Stryker Corporation (US)", "Stryker Corporation", "US", "USD", None, "F"),
    (2, "Stryker Canada", "Stryker Canada ULC", "CA", "CAD", 1, "F"),
    (3, "Stryker do Brasil", "Stryker do Brasil Ltda", "BR", "BRL", 1, "F"),
    (4, "Stryker Mexico", "Stryker Mexico S.A. de C.V.", "MX", "MXN", 1, "F"),
    (5, "Stryker Australia", "Stryker Australia Pty Ltd", "AU", "AUD", 1, "F"),
    (6, "Stryker Japan", "Stryker Japan K.K.", "JP", "JPY", 1, "F"),
    (7, "Stryker China", "Stryker (Shanghai) Medical Technology Co., Ltd.", "CN", "CNY", 1, "F"),
    (8, "Stryker Singapore", "Stryker Singapore Pte Ltd", "SG", "SGD", 1, "F"),
    (9, "Stryker India", "Stryker India Pvt Ltd", "IN", "INR", 1, "F"),
    (10, "Stryker Consolidation Elimination", "Stryker Consolidation Elimination", "US", "USD", 1, "T"),
]
NS_SUB_BY_COUNTRY = {"US": 1, "CO": 1, "CL": 1, "CA": 2, "BR": 3, "MX": 4, "AU": 5, "NZ": 5, "JP": 6, "CN": 7,
                     "SG": 8, "MY": 8, "TH": 8, "IN": 9, "AE": 1, "SA": 1, "TR": 1}
NS_SUB_CCY = {s[0]: s[4] for s in NS_SUBSIDIARIES}

D365_ENTITY_BY_COUNTRY = {"GB": "gb01", "DE": "de01", "NL": "de01", "IT": "de01", "ES": "de01", "FR": "fr01",
                          "CH": "ch01", "PL": "pl01", "TR": "pl01", "AE": "ae01", "SA": "ae01", "ZA": "za01"}
D365_ACCOUNTING_CCY = {"gb01": "GBP", "de01": "EUR", "fr01": "EUR", "ch01": "CHF", "pl01": "PLN", "ae01": "AED",
                       "za01": "ZAR", "us02": "USD", "au02": "AUD"}
D365_BU = {"gb01": "EMEA", "de01": "EMEA", "fr01": "EMEA", "ch01": "EMEA", "pl01": "EMEA", "ae01": "MEA",
           "za01": "MEA", "us02": "AMER", "au02": "ANZ"}
VAT = {"gb01": 0.20, "de01": 0.19, "fr01": 0.20, "ch01": 0.081, "pl01": 0.23, "ae01": 0.05, "za01": 0.15,
       "us02": 0.0, "au02": 0.10}

CUSTGROUP = {"Distributor": "DIST", "Dealer": "DEAL", "Agent": "AGNT", "GPO": "GPO", "IDN": "IDN", "Tender agent": "TNDR"}
CONTRACT_TYPE = {"Distributor": "Distribution Agreement", "Dealer": "Dealer Agreement", "Agent": "Agency Agreement",
                 "GPO": "GPO Pricing Agreement", "IDN": "GPO Pricing Agreement", "Tender agent": "Tender Framework"}
STEWARD = {"Americas": "MDM Stewardship – Americas", "EEMEA": "MDM Stewardship – EEMEA", "APAC": "MDM Stewardship – APAC"}
REGION_CODE = {"Americas": "AMER", "EEMEA": "EEMEA", "APAC": "APAC"}
GOLDEN_BASE = {"Americas": 1000, "EEMEA": 2000, "APAC": 3000}
TOP_SIZE = {"Americas": 2_900_000.0, "EEMEA": 2_300_000.0, "APAC": 1_900_000.0}
DECAY = 0.80

# Window-shaping plan. Dates: base lines fall in the window common to W46–W49 (7 Sep – 15 Nov 2026).
BASE_FROM, BASE_TO = D(2026, 9, 8), D(2026, 11, 13)

# cross-ERP duplicates: channel → (secondary system, legal entity / subsidiary, variant name, share of base revenue)
DUPLICATES = {
    "AM01": ("D365", "us02", "SUMMIT ORTHOPEDIC SUPPLY, L.L.C.", 0.40),
    "AM02": ("D365", "us02", "Great Lakes Surgical Ptnrs", 0.35),
    "AM04": ("D365", "us02", "Keystone Health Purch. Alliance", 0.45),
    "AM11": ("D365", "us02", "LONE STAR SURGICAL SOLUTIONS INC", 0.30),
    "AP01": ("D365", "au02", "Southern Cross Surgical P/L", 0.40),
    "AP04": ("D365", "au02", "MURRAY HEALTH PROCUREMENT GRP", 0.35),
    "AP09": ("D365", "au02", "Eureka Ortho Pty. Ltd.", 0.40),
    "EM04": ("NETSUITE", 1, "Gulf Crescent Medical Equip. L.L.C.", 0.30),
    "EM08": ("NETSUITE", 1, "NAJD HEALTHCARE SUPPLIES COMPANY", 0.35),
    "EM11": ("NETSUITE", 1, "Anatolia Tibbi Cihazlar AS", 0.30),
}

# extra lines (date, system, USD amount or share-of-size if < 10, kind, memo) planted to move ranks / flags week-over-week
EXTRA_LINES = {
    # recent invoices (enter the window in W47–W49)
    "AM01": [(D(2026, 11, 19), "NETSUITE", 0.25, "INVOICE", "Q4 replenishment – Triathlon knees")],
    "AM03": [(D(2026, 11, 24), "NETSUITE", 0.25, "INVOICE", "System 8 power tools refresh")],
    "AM09": [(D(2026, 11, 18), "NETSUITE", 0.30, "INVOICE", "Trauma consignment replenishment")],
    "AM11": [(D(2026, 12, 2), "D365", 520_000.0, "INVOICE", "Hospital system capital order – camera towers")],
    "EM01": [(D(2026, 12, 1), "D365", 0.25, "INVOICE", "Year-end hip & knee stocking order")],
    "EM02": [(D(2026, 11, 17), "D365", 0.25, "INVOICE", "Theatre equipment refresh")],
    "EM04": [(D(2026, 12, 1), "D365", 0.20, "INVOICE", "Neptune rovers – ministry tender lot 3")],
    "EM11": [(D(2026, 11, 25), "NETSUITE", 380_000.0, "INVOICE", "Export order – Ankara city hospital")],
    "AP01": [(D(2026, 11, 26), "NETSUITE", 0.25, "INVOICE", "Summer elective season stock")],
    "AP03": [(D(2026, 12, 3), "NETSUITE", 0.25, "INVOICE", "VBP tender allocation – knees")],
    "AP11": [(D(2026, 12, 1), "NETSUITE", 1_250_000.0, "INVOICE", "Mako SmartRobotics system – Bangkok private hospital")],
    # older invoices that age out of the rolling window (rank drops W47–W49)
    "AM10": [(D(2026, 9, 2), "NETSUITE", 610_000.0, "INVOICE", "Spine & trauma kit consignment conversion")],
    "EM15": [(D(2026, 8, 26), "D365", 420_000.0, "INVOICE", "Agency-arranged capital order – NHS trust")],
    "AP12": [(D(2026, 9, 1), "NETSUITE", 380_000.0, "INVOICE", "Endoscopy towers – Auckland DHB")],
    "AM24": [(D(2026, 8, 26), "NETSUITE", 41_000.0, "INVOICE", "Agency order – Hermosillo hospital")],
}
# size overrides (USD rolling base revenue) for the planted movers
SIZE_OVERRIDE = {"AM10": 88_000.0, "AM11": 150_000.0, "AP11": 120_000.0, "EM11": 140_000.0,
                 "AP12": 72_000.0, "EM15": 64_000.0}
# negative channels: (invoice date, invoice USD, credit date, credit USD, credit memo reason)
NEGATIVE = {
    "AM22": (D(2026, 9, 22), 48_000.0, D(2026, 11, 24), 71_000.0, "Return authorization – recalled instrument trays"),
    "EM22": (D(2026, 10, 6), 44_000.0, D(2026, 12, 3), 63_000.0, "Retroactive tender price correction"),
    "AP22": (D(2026, 9, 29), 36_000.0, D(2026, 11, 20), 52_000.0, "Q3 volume rebate settlement"),
}

# contracts: channel → list of (type override, signed, start, end, auto_renew, status)
CONTRACT_PLAN = {
    "AM02": [(None, D(2023, 1, 20), D(2023, 2, 1), D(2027, 1, 31), "N", "ACTIVE")],
    "AM08": [(None, D(2023, 12, 15), D(2024, 1, 1), D(2026, 12, 31), "N", "ACTIVE")],
    "AM13": [(None, D(2024, 2, 10), D(2024, 3, 1), D(2027, 2, 28), "Y", "ACTIVE")],
    "AM09": [(None, D(2022, 10, 20), D(2022, 11, 1), D(2026, 10, 31), "N", "EXPIRED")],
    "EM01": [(None, D(2022, 1, 10), D(2022, 1, 16), D(2027, 1, 15), "N", "IN_RENEWAL")],
    "EM06": [(None, D(2023, 12, 1), D(2023, 12, 21), D(2026, 12, 20), "N", "ACTIVE")],
    "EM04": [(None, D(2024, 2, 20), D(2024, 3, 2), D(2027, 3, 1), "Y", "ACTIVE")],
    "EM12": [(None, D(2023, 11, 20), D(2023, 12, 1), D(2026, 11, 30), "N", "EXPIRED"),
             (None, D(2026, 12, 2), D(2026, 12, 1), D(2029, 11, 30), "Y", "ACTIVE")],
    "AP03": [(None, D(2024, 1, 5), D(2024, 1, 11), D(2027, 1, 10), "N", "ACTIVE")],
    "AP06": [(None, D(2023, 12, 20), D(2023, 12, 29), D(2026, 12, 28), "N", "IN_RENEWAL")],
    "AP05": [(None, D(2024, 2, 1), D(2024, 2, 15), D(2027, 2, 14), "N", "ACTIVE")],
    "AM25": [(None, D(2021, 6, 15), D(2021, 7, 1), D(2026, 6, 30), "N", "TERMINATED")],
    "AM01": [(None, D(2020, 12, 1), D(2021, 1, 1), D(2023, 12, 31), "N", "EXPIRED"),
             (None, D(2023, 12, 5), D(2024, 1, 1), D(2028, 12, 31), "Y", "ACTIVE")],
    "EM02": [(None, D(2020, 3, 1), D(2020, 4, 1), D(2024, 3, 31), "N", "EXPIRED"),
             (None, D(2024, 3, 20), D(2024, 4, 1), D(2028, 3, 31), "Y", "ACTIVE")],
    "AP02": [(None, D(2021, 3, 15), D(2021, 4, 1), D(2024, 3, 31), "N", "EXPIRED"),
             (None, D(2024, 3, 25), D(2024, 4, 1), D(2029, 3, 31), "Y", "ACTIVE")],
}

# compliance cases: (case_id, channel, type, severity, status, opened, target, closed, owner, restricts, summary)
COMPLIANCE = [
    ("CMP-26-0412", "AM21", "Anti-corruption red flag (public tender)", "HIGH", "UNDER_REVIEW", D(2026, 10, 12), D(2027, 1, 15), None,
     "Compliance", "Y", "Unexplained success-fee commission paid to a sub-agent on a state hospital tender in Pará; Clean Company Act review."),
    ("CMP-26-0388", "AM12", "Third-party due diligence overdue", "MEDIUM", "OPEN", D(2026, 10, 2), D(2026, 12, 31), None,
     "Compliance", "N", "Biennial TPDD questionnaire and beneficial-ownership refresh not returned."),
    ("CMP-26-0455", "AM09", "Distributor licence expired (regulatory)", "HIGH", "OPEN", D(2026, 11, 19), D(2026, 12, 19), None,
     "Regulatory Affairs", "Y", "COFEPRIS medical-device distribution licence lapsed on 15 Nov 2026; renewal filed, not yet granted."),
    ("CMP-26-0471", "EM04", "Sanctions screening potential match", "HIGH", "OPEN", D(2026, 11, 24), D(2026, 12, 8), None,
     "Trade Compliance", "Y", "Screening hit on a newly disclosed 25% beneficial owner; channel BLOCKED in MDM pending clearance."),
    ("CMP-26-0301", "EM11", "Data-protection agreement missing", "LOW", "OPEN", D(2026, 9, 15), D(2027, 1, 31), None,
     "Legal", "N", "KVKK data-processing addendum for patient-identifiable implant registry data not on file."),
    ("CMP-26-0420", "EM08", "Regulatory licence renewal pending", "MEDIUM", "REMEDIATION", D(2026, 10, 20), D(2026, 12, 20), None,
     "Regulatory Affairs", "N", "SFDA MDMA establishment licence renewal submitted; distributor operating under grace period."),
    ("CMP-26-0275", "EM13", "Audit finding: demo-equipment documentation", "MEDIUM", "CLOSED", D(2026, 9, 1), D(2026, 11, 30), D(2026, 11, 27),
     "Compliance", "N", "Loaned demonstration equipment lacked signed loan agreements; remediated and verified."),
    ("CMP-26-0366", "AP10", "Anti-bribery investigation (tender consultancy fees)", "HIGH", "OPEN", D(2026, 9, 28), D(2027, 2, 28), None,
     "Legal", "N", "Consultancy fees paid to a hospital tender adviser under internal investigation by Legal (privileged)."),
    ("CMP-26-0433", "AP20", "Third-party due diligence overdue", "MEDIUM", "OPEN", D(2026, 11, 2), D(2026, 12, 31), None,
     "Compliance", "N", "Anti-corruption certification and TPDD refresh outstanding for 34 days."),
    ("CMP-26-0219", "AP13", "Litigation hold: sub-dealer contract dispute", "LOW", "OPEN", D(2026, 8, 20), D(2027, 3, 31), None,
     "Legal", "N", "Former sub-dealer claims wrongful termination; legal hold on channel correspondence."),
    ("CMP-26-0158", "AM05", "Anti-kickback review of GPO admin fees", "LOW", "CLOSED", D(2026, 7, 1), D(2026, 9, 30), D(2026, 9, 29),
     "Legal", "N", "Administrative fee structure reviewed against the AKS GPO safe harbour; no findings."),
    ("CMP-26-0489", "AP02", "Marketing-authorisation documentation gap", "MEDIUM", "OPEN", D(2026, 12, 2), D(2027, 1, 30), None,
     "Regulatory Affairs", "N", "PMD Act MAH technical-file references missing for two imported SKUs."),
]
LEGAL_STATUS = {"AM21": ("UNDER_REVIEW", D(2026, 10, 12)), "EM04": ("BLOCKED", D(2026, 11, 26)),
                "AP13": ("UNDER_REVIEW", D(2026, 8, 20)), "AP10": ("UNDER_REVIEW", D(2026, 9, 28))}
ENHANCED_TIER = {"Tender agent"}
ENHANCED_COUNTRIES = {"BR", "MX", "CN", "IN", "TR", "AE", "SA"}


def _weekday(rng: random.Random, lo: dt.date, hi: dt.date) -> dt.date:
    span = (hi - lo).days
    for _ in range(50):
        d = lo + dt.timedelta(days=rng.randint(0, span))
        if d.weekday() < 5:
            return d
    return lo


def fx_rate(ccy: str, day: dt.date) -> float:
    """USD per unit for the month of `day` (the same table the generator ships in bronze_mdm_fx_rate)."""
    base = FX_BASE[ccy]
    if ccy == "USD":
        return 1.0
    k = (sum(ord(c) for c in ccy) % 5 + 1) / 3.0
    drift = FX_DRIFT[max(0, min(4, day.month - 8))] * k
    return round(base * (1 + drift), 8)


def _round_ccy(v: float, ccy: str) -> float:
    return float(round(v)) if ccy == "JPY" else round(v, 2)


def _pick_item(rng: random.Random, amount_usd: float, ctype: str) -> tuple[tuple, int]:
    """Item + quantity whose extended price is closest to the target amount."""
    best = None
    pool = ITEMS if amount_usd >= 900_000 else [i for i in ITEMS if i[4] < 900_000]
    if ctype in ("GPO", "IDN"):
        pool = [i for i in pool if i[2] != "Neurotechnology"] or pool
    for it in rng.sample(pool, len(pool)):
        qty = max(1, round(amount_usd / it[4]))
        if qty > 400:
            continue
        err = abs(qty * it[4] - amount_usd) / amount_usd
        if best is None or err < best[0]:
            best = (err, it, qty)
    return best[1], best[2]


# ──────────────────────────────────────────────────────────────────────── build


def build_tables() -> dict[str, Table]:
    rng = random.Random(SEED)
    T = _tables()
    ts0 = dt.datetime(2026, 12, 7, 5, 0, 0)

    # ---- reference: region hierarchy + FX
    for iso2, (iso3, name, sub, region, ccy) in COUNTRIES.items():
        T["bronze_mdm_region_hierarchy"].add(country_iso2=iso2, country_iso3=iso3, country_name=name, sub_region=sub,
                                             region=region, region_code=REGION_CODE[region], default_currency=ccy,
                                             effective_from=D(2025, 1, 1))
    for ccy in FX_BASE:
        for m in (8, 9, 10, 11, 12):
            T["bronze_mdm_fx_rate"].add(currency_code=ccy, rate_month=D(2026, m, 1), rate_to_usd=fx_rate(ccy, D(2026, m, 1)),
                                        rate_type="MONTH_AVG", source="Group Treasury")
    for s in NS_SUBSIDIARIES:
        T["bronze_netsuite_subsidiary"].add(id=s[0], name=s[1], legalname=s[2], country=s[3], currency=s[4], parent=s[5],
                                            iselimination=s[6], isinactive="F")

    # ---- channels: golden master, source customers, crosswalk
    ns_cust_id = 2400
    d365_seq = {}
    ns_by_channel: dict[str, list[int]] = {}
    d365_by_channel: dict[str, list[tuple[str, str]]] = {}
    channel_info: dict[str, dict] = {}
    xref_seq = 0

    def add_xref(gid, system, key, name, le, method, score, survivor, status="ACTIVE", eff_from=D(2024, 1, 1), eff_to=None):
        nonlocal xref_seq
        xref_seq += 1
        T["bronze_mdm_xref"].add(
            xref_id=f"XR-{xref_seq:05d}", golden_channel_id=gid, source_system=system,
            source_instance="NS-PROD-4410" if system == "NETSUITE" else "D365FO-PROD-EU1",
            source_entity="customer" if system == "NETSUITE" else "CustTable", source_key=key, source_name=name,
            source_legal_entity=str(le), match_method=method, match_score=score, is_survivor=survivor, xref_status=status,
            effective_from=eff_from, effective_to=eff_to)

    def new_ns_customer(name, country, ctype, sub, ccy, inactive="F", created=None):
        nonlocal ns_cust_id
        ns_cust_id += rng.randint(3, 17)
        cid = ns_cust_id
        T["bronze_netsuite_customer"].add(
            id=cid, entityid=f"C{cid + 100000}", companyname=name, subsidiary=sub, category=ctype, currency=ccy,
            billcountry=country, custentity_tax_reg_no=f"{country}-****{rng.randint(1000, 9999)}", isinactive=inactive,
            datecreated=created or dt.datetime(2019 + rng.randint(0, 5), rng.randint(1, 12), rng.randint(1, 28), 14, 0),
            lastmodifieddate=dt.datetime(2026, rng.randint(6, 11), rng.randint(1, 28), 9, 30))
        return cid

    def new_d365_account(name, country, ctype, entity, ccy, blocked=0):
        d365_seq[entity] = d365_seq.get(entity, 4100) + rng.randint(7, 61)
        acct = f"CUS-{d365_seq[entity]:06d}"
        T["bronze_d365_custtable"].add(
            ACCOUNTNUM=acct, DATAAREAID=entity, NAME=name, CUSTGROUP=CUSTGROUP.get(ctype, ctype), CURRENCY=ccy,
            COUNTRYREGIONID=COUNTRIES[country][0], VATNUM=f"{COUNTRIES[country][0]}****{rng.randint(100, 999)}",
            BLOCKED=blocked, CREATEDDATETIME=dt.datetime(2020 + rng.randint(0, 4), rng.randint(1, 12), rng.randint(1, 28), 8, 0),
            MODIFIEDDATETIME=dt.datetime(2026, rng.randint(6, 11), rng.randint(1, 28), 16, 45))
        return acct

    for region, chans in REGION_CHANNELS.items():
        for idx, (key, name, ctype, country, scen) in enumerate(chans, start=1):
            gid = f"GCH-{GOLDEN_BASE[region] + idx}"
            lifecycle = {"INACTIVE": "INACTIVE", "ONBOARD": "ONBOARDING"}.get(scen, "ACTIVE")
            legal, since = LEGAL_STATUS.get(key, ("CLEAR", D(2024, 1, 1)))
            primary = "D365" if region == "EEMEA" else "NETSUITE"
            dup = DUPLICATES.get(key)
            tier = "ENHANCED" if (ctype in ENHANCED_TIER or country in ENHANCED_COUNTRIES) else "STANDARD"
            rule = ("SOURCE_PRIORITY(" + ("NETSUITE>D365" if primary == "NETSUITE" else "D365>NETSUITE") + ") name/address; MOST_RECENT contacts"
                    if dup else "SINGLE_SOURCE")
            T["bronze_mdm_channel_golden"].add(
                golden_channel_id=gid, golden_name=name, channel_type=ctype, country_iso2=country,
                lifecycle_status=lifecycle, legal_status=legal, legal_status_since=since, compliance_tier=tier,
                duns_number=f"{rng.randint(10, 99)}{rng.randint(1000000, 9999999)}",
                tax_registration=f"{country}-****{rng.randint(1000, 9999)}", survivorship_source=primary,
                survivorship_rule=rule, data_steward=STEWARD[region], record_version=rng.randint(2, 9) + (3 if dup else 0),
                created_at=dt.datetime(2021, rng.randint(1, 12), rng.randint(1, 28), 10, 0),
                last_stewarded_at=dt.datetime(2026, 11, rng.randint(1, 27), 11, 15) if (dup or legal != "CLEAR") else
                dt.datetime(2026, rng.randint(3, 10), rng.randint(1, 28), 11, 15))
            ccy = COUNTRIES[country][4]
            ns_by_channel[key], d365_by_channel[key] = [], []
            inactive = "T" if lifecycle == "INACTIVE" else "F"
            if primary == "NETSUITE":
                sub = NS_SUB_BY_COUNTRY[country]
                cid = new_ns_customer(name, country, ctype, sub, ccy, inactive)
                ns_by_channel[key].append(cid)
                add_xref(gid, "NETSUITE", str(cid), name, sub, "DUNS_EXACT" if rng.random() < 0.7 else "TAX_ID_EXACT",
                         100.0, "Y")
            else:
                ent = D365_ENTITY_BY_COUNTRY[country]
                acct = new_d365_account(name, country, ctype, ent, ccy, blocked=2 if lifecycle == "INACTIVE" else 0)
                d365_by_channel[key].append((ent, acct))
                add_xref(gid, "D365", f"{ent}|{acct}", name, ent, "DUNS_EXACT" if rng.random() < 0.7 else "TAX_ID_EXACT",
                         100.0, "Y")
            if dup:
                system, le, vname, _share = dup
                if system == "D365":
                    acct = new_d365_account(vname, country, ctype, le, "AUD" if le == "au02" else "USD")
                    d365_by_channel[key].append((le, acct))
                    add_xref(gid, "D365", f"{le}|{acct}", vname, le, "FUZZY_NAME_ADDRESS", round(rng.uniform(86, 97), 2), "N",
                             eff_from=D(2025, 3, 1))
                else:
                    cid = new_ns_customer(vname, country, ctype, le, "USD")
                    ns_by_channel[key].append(cid)
                    add_xref(gid, "NETSUITE", str(cid), vname, le, "FUZZY_NAME_ADDRESS", round(rng.uniform(86, 97), 2), "N",
                             eff_from=D(2025, 3, 1))
            if key == "AP02":  # legacy duplicate inside NetSuite, merged by a steward, still used on one invoice
                legacy = new_ns_customer("Sakura Medical Trading KK (old)", country, ctype, NS_SUB_BY_COUNTRY[country], ccy,
                                         inactive="T", created=dt.datetime(2017, 5, 9, 9, 0))
                ns_by_channel[key].append(legacy)
                add_xref(gid, "NETSUITE", str(legacy), "Sakura Medical Trading KK (old)", NS_SUB_BY_COUNTRY[country],
                         "STEWARD_MANUAL", 100.0, "N", status="RETIRED", eff_from=D(2017, 5, 9), eff_to=None)
            channel_info[key] = {"gid": gid, "region": region, "type": ctype, "country": country, "scen": scen, "ccy": ccy,
                                 "primary": primary, "name": name}

    # unmapped D365 account (not yet stewarded) and intercompany customers
    unmapped_acct = new_d365_account("Ostsee Medizinhandel GmbH", "DE", "Distributor", "de01", "EUR")
    ic_ns = new_ns_customer("Stryker Singapore Pte Ltd (IC)", "SG", "Intercompany", 1, "USD")
    ic_d365 = new_d365_account("Stryker UK Limited (intercompany)", "GB", "IC", "gb01", "GBP")

    # ---- contracts
    ctr_seq = 100
    for region, chans in REGION_CHANNELS.items():
        for key, name, ctype, country, scen in chans:
            info = channel_info[key]
            plans = CONTRACT_PLAN.get(key)
            if plans is None:
                if scen == "ONBOARD":
                    start = D(2027, 1, 1)
                    plans = [(None, None, start, D(2029, 12, 31), "Y", "PENDING")]
                else:
                    start = D(2023 + rng.randint(0, 2), rng.randint(1, 12), 1)
                    end = D(2027 + rng.randint(1, 3), rng.choice([3, 6, 9, 12]), 28)
                    plans = [(None, start - dt.timedelta(days=rng.randint(8, 30)), start, end,
                              "Y" if rng.random() < 0.65 else "N", "ACTIVE")]
            for (tov, signed, start, end, auto, status) in plans:
                ctr_seq += rng.randint(1, 9)
                T["bronze_mdm_contract"].add(
                    contract_id=f"CTR-{start.year}-{ctr_seq:04d}", golden_channel_id=info["gid"],
                    contract_type=tov or CONTRACT_TYPE[ctype], franchise_scope=rng.choice(["All", "All", "Orthopaedics", "MedSurg"]),
                    signed_date=signed, start_date=start, end_date=end, auto_renew=auto,
                    notice_period_days=rng.choice([60, 90, 90, 120, 180]), contract_status=status,
                    contract_owner=f"Commercial Legal – {region}",
                    annual_commitment_usd=round(rng.uniform(0.6, 1.4) * max(40_000.0, TOP_SIZE[region] * 0.5 ** (rng.randint(0, 6))), -3))

    # ---- compliance
    for (cid, key, ctype_, sev, status, opened, target, closed, owner, restricts, summary) in COMPLIANCE:
        T["bronze_mdm_compliance_case"].add(case_id=cid, golden_channel_id=channel_info[key]["gid"], case_type=ctype_,
                                            severity=sev, case_status=status, opened_date=opened, target_close_date=target,
                                            closed_date=closed, owner_function=owner, restricts_sales=restricts, summary=summary)

    # ---- revenue documents
    ns_tx_id, ns_inv_no, ns_cm_no = 88000, 104210, 20480
    d365_inv_no = {}

    def ns_doc(cust_id, sub, ccy, day, usd, kind, memo, ctype, voided="F"):
        nonlocal ns_tx_id, ns_inv_no, ns_cm_no
        ns_tx_id += rng.randint(5, 40)
        it, qty = _pick_item(rng, usd, ctype)
        rate_usd = usd / qty
        rate_local = _round_ccy(rate_usd / fx_rate(ccy, day), ccy)
        amount_local = _round_ccy(rate_local * qty, ccy)
        sign = -1 if kind == "INVOICE" else 1
        base_ccy = NS_SUB_CCY[sub]
        exch = 1.0 if base_ccy == ccy else round(fx_rate(ccy, day) / fx_rate(base_ccy, day), 6)
        if kind == "INVOICE":
            ns_inv_no += rng.randint(3, 60)
            tranid, ttype = f"INV{ns_inv_no}", "CustInvc"
            status = "Paid In Full" if day < D(2026, 10, 15) else "Open"
        else:
            ns_cm_no += rng.randint(2, 20)
            tranid, ttype, status = f"CM{ns_cm_no}", "CustCred", "Fully Applied"
        created = dt.datetime.combine(day, dt.time(15, rng.randint(0, 59)))
        T["bronze_netsuite_transaction"].add(
            id=ns_tx_id, tranid=tranid, type=ttype, trandate=day, postingperiod=day.strftime("%b %Y"), entity=cust_id,
            subsidiary=sub, currency=ccy, exchangerate=exch, status=status, voided=voided, memo=memo,
            createddate=created, lastmodifieddate=created + dt.timedelta(days=rng.randint(0, 6), hours=2))
        T["bronze_netsuite_transactionline"].add(
            transaction=ns_tx_id, id=1, linesequencenumber=1, mainline="F", taxline="F", item=it[0], memo=it[1],
            department=it[2], **{"class": it[3]}, quantity=sign * qty, rate=rate_local, foreignamount=sign * amount_local,
            netamount=round(sign * amount_local * exch, 2))

    def d365_doc(entity, acct, ccy, day, usd, kind, memo, ctype):
        d365_inv_no[entity] = d365_inv_no.get(entity, 7300) + rng.randint(4, 90)
        inv = f"{entity.upper()}-CI-{d365_inv_no[entity]:06d}"
        it, qty = _pick_item(rng, usd, ctype)
        price = _round_ccy(usd / qty / fx_rate(ccy, day), ccy)
        sign = 1 if kind == "INVOICE" else -1
        amount = _round_ccy(sign * price * qty, ccy)
        tax = round(amount * VAT[entity], 2)
        acc_ccy = D365_ACCOUNTING_CCY[entity]
        exch = 100.0 if acc_ccy == ccy else round(fx_rate(ccy, day) / fx_rate(acc_ccy, day) * 100, 6)
        sales_id = f"SO-{entity.upper()}-{rng.randint(100000, 999999)}"
        T["bronze_d365_custinvoicejour"].add(
            INVOICEID=inv, DATAAREAID=entity, INVOICEACCOUNT=acct, ORDERACCOUNT=acct, INVOICEDATE=day, CURRENCYCODE=ccy,
            SALESBALANCE=amount, SUMTAX=tax, INVOICEAMOUNT=round(amount + tax, 2), EXCHRATE=exch, SALESID=sales_id,
            LEDGERVOUCHER=f"CIV{rng.randint(10000000, 99999999)}",
            CREATEDDATETIME=dt.datetime.combine(day, dt.time(10, rng.randint(0, 59))))
        franchise = {"Orthopaedics": "ORTHO", "MedSurg": "MEDSURG", "Neurotechnology": "NEURO"}[it[2]]
        T["bronze_d365_custinvoicetrans"].add(
            INVOICEID=inv, DATAAREAID=entity, LINENUM=1.0, ITEMID=it[0], NAME=memo if kind != "INVOICE" else it[1],
            QTY=sign * qty, SALESPRICE=price, LINEAMOUNT=amount, CURRENCYCODE=ccy, INVOICEDATE=day,
            DEFAULTDIMENSIONDISPLAYVALUE=f"{D365_BU[entity]}-{franchise}-{it[3].upper().replace(' & ', '').replace(' ', '')}",
            SALESID=sales_id)

    def emit(key, system, day, usd, kind, memo, secondary=False):
        info = channel_info[key]
        if system == "NETSUITE":
            cid = ns_by_channel[key][1 if secondary and len(ns_by_channel[key]) > 1 else 0]
            sub = int(T["bronze_netsuite_customer"].rows[[r["id"] for r in T["bronze_netsuite_customer"].rows].index(cid)]["subsidiary"])
            ccy = "USD" if (info["region"] == "EEMEA") else info["ccy"]
            ns_doc(cid, sub, ccy, day, usd, kind, memo, info["type"])
        else:
            pairs = d365_by_channel[key]
            ent, acct = pairs[1 if secondary and len(pairs) > 1 else 0]
            ccy = {"us02": "USD", "au02": "AUD"}.get(ent, info["ccy"])
            d365_doc(ent, acct, ccy, day, usd, kind, memo, info["type"])

    for region, chans in REGION_CHANNELS.items():
        for key, name, ctype, country, scen in chans:
            info = channel_info[key]
            if scen.startswith("S"):
                k = int(scen[1:])
                size = SIZE_OVERRIDE.get(key, TOP_SIZE[region] * DECAY ** (k - 1) * rng.uniform(0.94, 1.06))
                extras = EXTRA_LINES.get(key, [])
                share_extra = sum(e[2] for e in extras if e[2] < 10)
                base_total = size * (1 - share_extra)
                dup = DUPLICATES.get(key)
                if dup:
                    other, _, _, share = dup
                    emit(key, info["primary"], _weekday(rng, BASE_FROM, BASE_TO), base_total * (1 - share), "INVOICE",
                         "Channel replenishment order")
                    emit(key, other, _weekday(rng, BASE_FROM, BASE_TO), base_total * share, "INVOICE",
                         "Order via acquired business unit" if other == "D365" else "US export sale", secondary=True)
                else:
                    day = _weekday(rng, BASE_FROM, D(2026, 10, 30)) if key == "AM09" else _weekday(rng, BASE_FROM, BASE_TO)
                    emit(key, info["primary"], day, base_total, "INVOICE", "Channel replenishment order")
                for (day, system, amt, kind, memo) in extras:
                    usd = amt * size if amt < 10 else amt
                    secondary = system != info["primary"]
                    emit(key, system, day, usd, kind, memo, secondary=secondary)
                if key == "AP02":  # invoice posted on the retired legacy record
                    emit(key, "NETSUITE", D(2026, 9, 15), size * 0.15, "INVOICE", "Posted on legacy customer record",
                         secondary=True)
            elif scen == "NEG":
                inv_day, inv_usd, cm_day, cm_usd, reason = NEGATIVE[key]
                emit(key, info["primary"], inv_day, inv_usd, "INVOICE", "Channel replenishment order")
                emit(key, info["primary"], cm_day, cm_usd, "CREDIT_MEMO", reason)
            elif scen == "ZERO_OLD":
                for (day, system, amt, kind, memo) in EXTRA_LINES[key]:
                    emit(key, system, day, amt, kind, memo)

    # DQ exceptions: voided invoice, intercompany sales, unmapped account
    ns_doc(ns_by_channel["AM01"][0], 1, "USD", D(2026, 10, 2), 184_000.0, "INVOICE", "Duplicate keyed in error – voided", "Distributor",
           voided="T")
    ns_doc(ic_ns, 1, "USD", D(2026, 10, 14), 310_000.0, "INVOICE", "Intercompany transfer – Singapore hub stock", "Distributor")
    d365_doc("gb01", ic_d365, "GBP", D(2026, 11, 10), 95_000.0, "INVOICE", "Intercompany recharge", "Distributor")
    d365_doc("de01", unmapped_acct, "EUR", D(2026, 11, 26), 57_000.0, "INVOICE", "First order – new distributor", "Distributor")

    for t in T.values():
        if not 1 <= len(t.rows) <= MAX_ROWS:
            raise AssertionError(f"{t.name} has {len(t.rows)} rows (must be 1–{MAX_ROWS})")
    return T


# ──────────────────────────────────────────────────────────────────────── SQL emission


def sql_literal(v, typ: str) -> str:
    if v is None:
        return "NULL"
    t = typ.upper()
    if t == "DATE":
        return f"DATE'{v.isoformat()}'"
    if t == "TIMESTAMP":
        return f"TIMESTAMP'{v.isoformat(sep=' ')}'"
    if t in ("INT", "BIGINT"):
        return str(int(v))
    if t.startswith("DECIMAL") or t == "DOUBLE":
        return f"CAST({float(v)!r} AS {t})"
    s = str(v).replace("\\", "\\\\").replace("'", "\\'")  # Spark: '' is NOT an escape (it concatenates literals)
    return f"'{s}'"


def ddl_statements(fq_schema: str, tables: dict[str, Table]) -> list[str]:
    out = []
    for t in tables.values():
        cols = ",\n  ".join(f"`{c}` {typ} COMMENT {sql_literal(cm, 'STRING')}" for c, typ, cm in t.columns)
        out.append(f"CREATE OR REPLACE TABLE {fq_schema}.{t.name} (\n  {cols}\n) COMMENT {sql_literal(t.comment, 'STRING')}")
        values = ",\n".join("(" + ", ".join(sql_literal(r[c], typ) for c, typ, _ in t.columns) + ")" for r in t.rows)
        out.append(f"INSERT INTO {fq_schema}.{t.name} VALUES\n{values}")
    return out


def summary(tables: dict[str, Table]) -> dict:
    return {name: len(t.rows) for name, t in tables.items()}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--summary", action="store_true")
    ap.add_argument("--load", action="store_true")
    ap.add_argument("--profile", default=os.environ.get("UC12_PROFILE", "fevm-serverless-stable-bico5u"))
    ap.add_argument("--catalog", default="serverless_stable_bico5u_catalog")
    ap.add_argument("--schema", default="stryker_uc12_revenue_updates")
    ap.add_argument("--warehouse", default="caa78c73ee203340")
    a = ap.parse_args()
    tables = build_tables()
    print(json.dumps(summary(tables), indent=1))
    if a.load:
        sys.path.insert(0, str(HERE.parents[1] / "app"))
        os.environ.setdefault("UC12_PROFILE", a.profile)
        os.environ.setdefault("UC12_WAREHOUSE_ID", a.warehouse)
        from backend.core.sqlrun import WarehouseRunner

        r = WarehouseRunner()
        fq = f"{a.catalog}.{a.schema}"
        r.execute(f"CREATE SCHEMA IF NOT EXISTS {fq} COMMENT 'Stryker UC12 · weekly channel revenue updates for the "
                  f"Division Head: NetSuite + Dynamics 365 revenue conformed through the Global MDM box (bronze → silver → gold).'")
        for stmt in ddl_statements(fq, tables):
            r.execute(stmt)
        print(f"loaded {len(tables)} bronze tables into {fq}")


if __name__ == "__main__":
    main()
