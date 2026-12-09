"""Curated scenario catalogue for the synthetic Stryker channel-revenue data (fictional channel names).

Every channel row: (key, name, type, country, scenario). Scenario tags drive what the generator plants:

  S1..S21  selling channel, S1 = largest rolling revenue in its region (revenue sizes fall off geometrically)
  NEG      active channel whose credit memos exceed its invoices in the latest window
  ZERO     active channel with no invoices in the rolling window
  ZERO_OLD active channel whose only invoice ages out of the window (becomes zero in W48)
  INACTIVE terminated channel (MDM lifecycle INACTIVE, no sales)
  ONBOARD  channel being onboarded (MDM lifecycle ONBOARDING, no sales yet)

Which ERP bills a channel follows the (synthetic) system landscape:
  Oracle NetSuite      Americas + APAC subsidiaries, plus US export sales to the Middle East
  Dynamics 365 F&O     EEMEA legal entities, plus two acquired business units (us02 · au02) that bill some
                        Americas / APAC channels again  →  cross-ERP duplicates the MDM crosswalk resolves
"""
from __future__ import annotations

AMERICAS = [
    ("AM01", "Summit Orthopedic Supply LLC", "Distributor", "US", "S1"),
    ("AM02", "Great Lakes Surgical Partners", "Distributor", "US", "S2"),
    ("AM03", "Pacific Coast MedSurg Distributors", "Distributor", "US", "S3"),
    ("AM04", "Keystone Health Purchasing Alliance", "GPO", "US", "S4"),
    ("AM05", "Cascadia Integrated Health Network", "IDN", "US", "S5"),
    ("AM06", "Northstar Surgical Canada Inc.", "Distributor", "CA", "S6"),
    ("AM07", "Ortomed Brasil Distribuidora Ltda", "Distributor", "BR", "S7"),
    ("AM08", "Bayou Medical Distribution Inc.", "Distributor", "US", "S8"),
    ("AM09", "Grupo Quirúrgico del Norte SA de CV", "Distributor", "MX", "S9"),
    ("AM10", "Heartland Ortho Partners", "Agent", "US", "S10"),
    ("AM11", "Lone Star Surgical Solutions", "Dealer", "US", "S11"),
    ("AM12", "Rocky Mountain Spine & Trauma LLC", "Agent", "US", "S12"),
    ("AM13", "Andes Ortopedia Distribuciones SAS", "Distributor", "CO", "S13"),
    ("AM14", "Maple Leaf Medical Supply Ltd.", "Dealer", "CA", "S14"),
    ("AM15", "Cordillera Médica SpA", "Distributor", "CL", "S15"),
    ("AM16", "Paulista Cirúrgica Comercial Ltda", "Dealer", "BR", "S16"),
    ("AM17", "Gulf States Surgical Supply", "Dealer", "US", "S17"),
    ("AM18", "Medica Bajío SA de CV", "Dealer", "MX", "S18"),
    ("AM19", "Appalachian Ortho Group", "Agent", "US", "S19"),
    ("AM20", "Laurentian Orthopédie Inc.", "Agent", "CA", "S20"),
    ("AM21", "Amazonas Hospitalar Ltda", "Tender agent", "BR", "S21"),
    ("AM22", "Tri-County Surgical Services", "Dealer", "US", "NEG"),
    ("AM23", "Prairie Health Purchasing Cooperative", "GPO", "US", "ZERO"),
    ("AM24", "Sonora Médica Integral SA de CV", "Agent", "MX", "ZERO_OLD"),
    ("AM25", "Atlantic Surgical Resources Inc.", "Distributor", "US", "INACTIVE"),
    ("AM26", "Patagonia Salud Distribuciones SA", "Distributor", "CL", "ONBOARD"),
]

EEMEA = [
    ("EM01", "Rheinland Medizintechnik GmbH", "Distributor", "DE", "S1"),
    ("EM02", "Albion Surgical Supplies Ltd", "Distributor", "GB", "S2"),
    ("EM03", "Lumière Chirurgie SAS", "Distributor", "FR", "S3"),
    ("EM04", "Gulf Crescent Medical Equipment LLC", "Distributor", "AE", "S4"),
    ("EM05", "Helvetia MedTech AG", "Distributor", "CH", "S5"),
    ("EM06", "Lombardia Ortopedia S.r.l.", "Distributor", "IT", "S6"),
    ("EM07", "Iberia Quirúrgica S.L.", "Distributor", "ES", "S7"),
    ("EM08", "Najd Healthcare Supplies Co.", "Distributor", "SA", "S8"),
    ("EM09", "Hanse Klinikbedarf GmbH", "GPO", "DE", "S9"),
    ("EM10", "Delta Medical Benelux B.V.", "Distributor", "NL", "S10"),
    ("EM11", "Anatolia Tıbbi Cihazlar A.Ş.", "Distributor", "TR", "S11"),
    ("EM12", "Cape Surgical Distributors (Pty) Ltd", "Distributor", "ZA", "S12"),
    ("EM13", "Vistula Medical Sp. z o.o.", "Distributor", "PL", "S13"),
    ("EM14", "Bavaria OrthoVertrieb GmbH", "Dealer", "DE", "S14"),
    ("EM15", "Thames Orthopaedic Partners Ltd", "Agent", "GB", "S15"),
    ("EM16", "Provence Médical Distribution SARL", "Dealer", "FR", "S16"),
    ("EM17", "Midlands Theatre Supplies Ltd", "Dealer", "GB", "S17"),
    ("EM18", "Highveld Ortho Supplies (Pty) Ltd", "Dealer", "ZA", "S18"),
    ("EM19", "Emirates Surgical Trading Est.", "Agent", "AE", "S19"),
    ("EM20", "Nordsee Klinik Service GmbH", "Dealer", "DE", "S20"),
    ("EM21", "Marmara Medikal Ltd. Şti.", "Agent", "TR", "S21"),
    ("EM22", "Silesia Medica Sp. z o.o.", "Dealer", "PL", "NEG"),
    ("EM23", "Red Sea Medical Co.", "Agent", "SA", "ZERO"),
    ("EM24", "Kalahari Health Partners (Pty) Ltd", "Agent", "ZA", "ZERO"),
    ("EM25", "Pennine Surgical Ltd", "Distributor", "GB", "INACTIVE"),
    ("EM26", "Seine Santé Services SAS", "Agent", "FR", "ONBOARD"),
]

APAC = [
    ("AP01", "Southern Cross Surgical Pty Ltd", "Distributor", "AU", "S1"),
    ("AP02", "Sakura Medical Trading K.K.", "Distributor", "JP", "S2"),
    ("AP03", "Huaxia Medical Devices Distribution Co., Ltd.", "Distributor", "CN", "S3"),
    ("AP04", "Murray Health Procurement Group", "GPO", "AU", "S4"),
    ("AP05", "Merlion Surgical Pte Ltd", "Distributor", "SG", "S5"),
    ("AP06", "Indus Surgicals Pvt Ltd", "Distributor", "IN", "S6"),
    ("AP07", "Jiangnan Orthopaedic Supply Co., Ltd.", "Distributor", "CN", "S7"),
    ("AP08", "Kansai Ortho Service Co., Ltd.", "Dealer", "JP", "S8"),
    ("AP09", "Eureka Orthopaedics Pty Ltd", "Dealer", "AU", "S9"),
    ("AP10", "Lingnan Surgical Trading Co., Ltd.", "Tender agent", "CN", "S10"),
    ("AP11", "Siam Ortho Distribution Co., Ltd.", "Distributor", "TH", "S11"),
    ("AP12", "Tasman Medical NZ Ltd", "Distributor", "NZ", "S12"),
    ("AP13", "Klang Valley Medik Sdn Bhd", "Distributor", "MY", "S13"),
    ("AP14", "Yangtze Healthcare Group Procurement", "IDN", "CN", "S14"),
    ("AP15", "Straits Healthcare Supplies Pte Ltd", "Dealer", "SG", "S15"),
    ("AP16", "Deccan Ortho Care Pvt Ltd", "Dealer", "IN", "S16"),
    ("AP17", "Hokkaido Iryo Kiki K.K.", "Agent", "JP", "S17"),
    ("AP18", "Coral Coast Surgical Pty Ltd", "Agent", "AU", "S18"),
    ("AP19", "Kyushu Medical Partners K.K.", "Dealer", "JP", "S19"),
    ("AP20", "Ganges Medical Agencies Pvt Ltd", "Agent", "IN", "S20"),
    ("AP21", "Lion City Medtech Pte Ltd", "Agent", "SG", "S21"),
    ("AP22", "Mumbai Surgical House Pvt Ltd", "Dealer", "IN", "NEG"),
    ("AP23", "Pearl River Medical Agency Co., Ltd.", "Agent", "CN", "ZERO"),
    ("AP24", "Canterbury Surgical NZ Ltd", "Dealer", "NZ", "ZERO"),
    ("AP25", "Borneo Medical Supplies Sdn Bhd", "Dealer", "MY", "INACTIVE"),
    ("AP26", "Chao Phraya Medical Co., Ltd.", "Dealer", "TH", "ONBOARD"),
]

REGION_CHANNELS = {"Americas": AMERICAS, "EEMEA": EEMEA, "APAC": APAC}

# country_iso2 → (iso3, name, sub_region, region, invoicing currency)
COUNTRIES = {
    "US": ("USA", "United States", "North America", "Americas", "USD"),
    "CA": ("CAN", "Canada", "North America", "Americas", "CAD"),
    "MX": ("MEX", "Mexico", "Latin America", "Americas", "MXN"),
    "BR": ("BRA", "Brazil", "Latin America", "Americas", "BRL"),
    "CO": ("COL", "Colombia", "Latin America", "Americas", "USD"),
    "CL": ("CHL", "Chile", "Latin America", "Americas", "USD"),
    "GB": ("GBR", "United Kingdom", "Western Europe", "EEMEA", "GBP"),
    "DE": ("DEU", "Germany", "Western Europe", "EEMEA", "EUR"),
    "FR": ("FRA", "France", "Western Europe", "EEMEA", "EUR"),
    "IT": ("ITA", "Italy", "Western Europe", "EEMEA", "EUR"),
    "ES": ("ESP", "Spain", "Western Europe", "EEMEA", "EUR"),
    "NL": ("NLD", "Netherlands", "Western Europe", "EEMEA", "EUR"),
    "CH": ("CHE", "Switzerland", "Western Europe", "EEMEA", "CHF"),
    "PL": ("POL", "Poland", "Emerging Europe", "EEMEA", "PLN"),
    "TR": ("TUR", "Türkiye", "Emerging Europe", "EEMEA", "EUR"),
    "AE": ("ARE", "United Arab Emirates", "Middle East & Africa", "EEMEA", "AED"),
    "SA": ("SAU", "Saudi Arabia", "Middle East & Africa", "EEMEA", "USD"),
    "ZA": ("ZAF", "South Africa", "Middle East & Africa", "EEMEA", "ZAR"),
    "AU": ("AUS", "Australia", "ANZ", "APAC", "AUD"),
    "NZ": ("NZL", "New Zealand", "ANZ", "APAC", "AUD"),
    "JP": ("JPN", "Japan", "Japan", "APAC", "JPY"),
    "CN": ("CHN", "China", "Greater China", "APAC", "CNY"),
    "SG": ("SGP", "Singapore", "Southeast Asia", "APAC", "SGD"),
    "MY": ("MYS", "Malaysia", "Southeast Asia", "APAC", "USD"),
    "TH": ("THA", "Thailand", "Southeast Asia", "APAC", "USD"),
    "IN": ("IND", "India", "India", "APAC", "INR"),
}

# month-average rate: USD per 1 unit of currency (Aug … Dec 2026), Treasury-published in the MDM reference domain
FX_BASE = {
    "USD": 1.0, "CAD": 0.7310, "BRL": 0.1812, "MXN": 0.0541, "EUR": 1.0915, "GBP": 1.2702, "CHF": 1.1318,
    "PLN": 0.2531, "AED": 0.27229, "ZAR": 0.05512, "AUD": 0.6608, "JPY": 0.006712, "CNY": 0.13815,
    "SGD": 0.7462, "INR": 0.011938,
}
FX_DRIFT = [0.0, 0.004, -0.003, 0.006, 0.002]  # Aug, Sep, Oct, Nov, Dec multipliers (1 + drift × currency factor)

# Stryker-style catalogue: (sku, description, franchise, product line, unit price USD)
ITEMS = [
    ("5515-B-500", "Triathlon Tritanium Cone Augment Baseplate", "Orthopaedics", "Knees", 3200.0),
    ("5532-G-411", "Triathlon CR Femoral Component #4", "Orthopaedics", "Knees", 4100.0),
    ("6276-4-150", "Accolade II Femoral Stem 132°", "Orthopaedics", "Hips", 3600.0),
    ("6020-0015", "Trident II Tritanium Acetabular Shell", "Orthopaedics", "Hips", 2800.0),
    ("4755-2-140", "Gamma4 Trochanteric Nail 125°", "Orthopaedics", "Trauma & Extremities", 2100.0),
    ("1806-4500", "T2 Alpha Tibial Nail", "Orthopaedics", "Trauma & Extremities", 1900.0),
    ("MAKO-SR-TKA", "Mako SmartRobotics System (TKA / THA)", "Orthopaedics", "Robotics", 1250000.0),
    ("48231050", "Tritanium PL Posterior Lumbar Cage", "Orthopaedics", "Spine", 2400.0),
    ("7400-000-000", "System 8 Power Tools Kit", "MedSurg", "Instruments", 28000.0),
    ("0703-001-000", "Neptune 3 Waste Management Rover", "MedSurg", "Instruments", 46000.0),
    ("1688-010-300", "1688 AIM 4K Camera System", "MedSurg", "Endoscopy", 62000.0),
    ("FL27-PROCUITY", "ProCuity Bed Series", "MedSurg", "Medical", 18500.0),
    ("99577-001", "LIFEPAK 15 Monitor / Defibrillator", "MedSurg", "Medical", 34000.0),
    ("M0035-EVOLVE", "Surpass Evolve Flow Diverter", "Neurotechnology", "Neurovascular", 11500.0),
    ("TGT-DC-360", "Target 360 Detachable Coils", "Neurotechnology", "Neurovascular", 1450.0),
]
