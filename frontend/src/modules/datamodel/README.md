# Data-model explorer (Architecture → Domains → Entities → Columns)

The zoomable ER explorer on the Data model page of `stryker-uc12-revenue-updates`. Oracle NetSuite, Microsoft
Dynamics 365 F&O and the Global MDM sit outside the Databricks boundary. Inside it are Unity Catalog bronze → silver
→ gold and the app's Lakebase schema, drawn as swimlanes, plus the app, Genie and the Teams / email delivery. You can
zoom from business domains down to entities and columns with logical FKs.

Interaction: mouse-wheel / pinch zoom, pan, Fit to screen, click to zoom in, breadcrumb / Zoom out, hover traces
relationships, a table drawer, **Export SVG** (vector, logos embedded) and **Download PNG** (2×) of the current level.

## Files

| File | Role | App-specific? |
|---|---|---|
| `types.ts` | The generic `ErModel` (tables, domains, relationships, lanes, architecture) | no |
| `adapter.ts` | `toErModel(payload)`: `/api/data-model` → `ErModel`; derives what a payload lacks | **yes** |
| `config.ts` | Databricks products + the lanes (bronze · silver · gold · Lakebase app schema) | **yes** |
| `layout.ts` | Deterministic layouts for the 4 levels (one shared lanes × domain-columns grid) | no |
| `ErExplorer.tsx` | Toolbar (the app's `Button` / `Segmented`), breadcrumb, animated level changes, drawers, export | no |
| `ErCanvas.tsx` | `@xyflow/react` canvas (lazy chunk) | no |
| `exportSvg.ts` | `renderErSvg`, `svgToPngBlob`, `exportLevel` (loaded on first export) | no |
| `Drawers.tsx`, `Legend.tsx`, `paint.tsx`, `relations.ts`, `ui.tsx`, `logos/` | details, colours, drawer + canvas boundary, logos | no |

The module depends only on `react`, `framer-motion`, `lucide-react` and `@xyflow/react@12.12.1`, plus the app's
design-token utility classes. The page is `src/pages/data-model/DataModel.tsx`:

```tsx
const model = useMemo(() => toErModel(data), [data]);
<ErExplorer model={model} filePrefix="stryker-uc12-revenue-updates-data-model" dark={theme === "dark"} sourceSlot={…} />
```

## Payload the adapter reads (`GET /api/data-model` → `Envelope<DataModelPayload>`, see `src/lib/types.ts`)

- `tables[]`: `{name, schema, layer, comment, row_count, primary_key, domain, full_name, columns[{name, type, comment, nullable}]}`.
  `layer` is one of `bronze | silver | gold | lakebase_app`.
- `schemas[]`: `{name, comment, full_name, layer?}`. Set `layer: "lakebase_app"` on the Lakebase schema.
- `domains[]`: `{name, description, tables: ["schema.table", …]}`. Every table belongs to exactly one domain. The id is
  the slug of the name.
- `relationships[]`: `{from, to, label}`, written `"schema.table.col"`, or `"schema.table.(a, b)"` for a composite key.
- `primary_keys`: `{table: [cols]}`.
- `architecture`: `{title, boundary, nodes[], edges[]}`.
  - Each node is `{id, label, kind, lane?, sublabel?, col?, row?, targets?, summary?, facts?}`, where `kind` is one of
    `external | uc | lakebase | app | genie | consumer`.
  - Each edge is `{from, to, label}`.

Unity Catalog (`serverless_stable_bico5u_catalog.stryker_uc12_revenue_updates`) and Lakebase
(`databricks_postgres.stryker_uc12_revenue_updates`) use the same schema name. So the lane always comes from the
explicit `layer`. Table ids are `<schema>.<table>`. If a Unity Catalog table and a Lakebase table ever share
`schema.table`, the Lakebase one becomes `lakebase:<schema>.<table>`. A reference to that shared name resolves to the
copy in the same store as the other end of the relationship.

Architecture nodes without `col` / `row` are placed by the adapter:
- outside systems are stacked on the left;
- bronze → silver → gold → app → consumers sit on one row;
- the Lakebase app schema goes under the app, and Genie under gold.

The three systems of record get their summary, read/write facts and bronze landing tables from the adapter when the
payload does not carry them. Each is matched by its label:
- NetSuite → `bronze_netsuite_*`;
- Dynamics 365 → `bronze_d365_*`;
- Global MDM → `bronze_mdm_*`.

When the payload leaves something out, the adapter derives it, and the UI says what was derived:
- no `domains`: the tables' own `domain`, else one domain per layer;
- no `relationships`: column-level `fk`, else `*_id` columns that match another table's single-column key;
- no `architecture`: one node per lane, plus the app and the systems whose landing tables exist;
- no keys: the leading `*_id` column.

Tests: `ErExplorer.test.tsx`, `adapter.test.ts`, `exportSvg.test.ts` and `layout.test.ts` run against
`__fixtures__/data-model.json`, a synthetic payload of this app. `__fixtures__/raster.ts` stands in for image decoding
and canvas rasterising, which jsdom lacks.
