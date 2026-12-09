// Presentation defaults: Databricks products (badges + legend) and the swimlanes of the Revenue Updates data model —
// Unity Catalog bronze → silver → gold, then the Lakebase schema that holds the app's operational state. A payload's
// schema comments override each lane's one-line meaning where the schema describes a single lane.
import type { ErLane, ErProduct } from "./types";

export const PRODUCTS: Record<string, ErProduct> = {
  "unity-catalog": { key: "unity-catalog", label: "Unity Catalog", role: "Governed tables, comments, permissions and lineage for every analytical layer" },
  "delta-lake": { key: "delta-lake", label: "Delta Lake", role: "Open table format of the medallion layers" },
  lakebase: { key: "lakebase", label: "Lakebase", role: "Managed Postgres: published digests, watch items, the Teams outbox, rules, roles and audit, in milliseconds" },
  mlflow: { key: "mlflow", label: "MLflow", role: "Experiments, traces and registered models in Unity Catalog" },
  genie: { key: "genie", label: "Genie", role: "Natural-language follow-up questions over the governed gold tables (the Chat page)" },
  "databricks-apps": { key: "databricks-apps", label: "Databricks Apps", role: "The app itself: reads governed data, writes only its own operational state" },
  databricks: { key: "databricks", label: "Databricks", role: "The platform boundary" },
};

/** Products the legend explains, in order. */
export const LEGEND_PRODUCTS = ["unity-catalog", "delta-lake", "lakebase", "databricks-apps", "genie"];

export const MEDALLION_LANES: ErLane[] = [
  { id: "bronze", title: "Bronze", tag: "raw extracts", hue: 22, sat: 78, products: ["unity-catalog", "delta-lake"],
    meaning: "NetSuite, Dynamics 365 and Global MDM extracts with their native field names", storage: "Unity Catalog Delta tables" },
  { id: "silver", title: "Silver", tag: "conformed", hue: 214, sat: 22, products: ["unity-catalog", "delta-lake"],
    meaning: "MDM crosswalk resolves cross-ERP duplicates; FX → USD; NetSuite sign convention; DQ exceptions", storage: "Unity Catalog Delta tables" },
  { id: "gold", title: "Gold", tag: "weekly update", hue: 40, sat: 88, products: ["unity-catalog", "delta-lake"],
    meaning: "Weekly channel revenue, scorecard, weekly update facts and DQ results", storage: "Unity Catalog Delta tables" },
  { id: "lakebase_app", title: "Lakebase app schema", tag: "operational state", hue: 160, sat: 58, products: ["lakebase"],
    meaning: "The app's operational state: digests, watch items + triage events, Teams outbox, alert rules, chat, agent runs, roles and audit",
    storage: "Lakebase Postgres · owned by the app" },
];

export const LANE_ORDER = MEDALLION_LANES.map((l) => l.id);

/** A lane for a layer the defaults do not know (kept neutral so it never looks like a status colour). */
export function fallbackLane(id: string): ErLane {
  return { id, title: id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, " "), tag: "layer", hue: 220, sat: 10, products: ["unity-catalog"],
    meaning: "", storage: "" };
}
