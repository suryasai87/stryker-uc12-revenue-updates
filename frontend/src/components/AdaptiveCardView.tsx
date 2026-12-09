// Renders the Adaptive Card subset the backend produces (types.ts AcElement / AdaptiveCard) the way Microsoft Teams
// shows it: white card, subtle border, Segoe-like type — even in the app's dark theme, so a preview reads like Teams.
// Supported: TextBlock (size / weight / color / isSubtle / wrap / spacing / separator, **bold** and [links](url)),
// FactSet, ColumnSet / Column (width auto | stretch | weight | "Npx"), Container (style tints), ActionSet and
// card-level actions (Action.OpenUrl → buttons that open a new tab). Unknown element types render as a JSON preview.
import { ExternalLink } from "lucide-react";
import { CSSProperties, ReactNode } from "react";
import type { AcAction, AcElement, AdaptiveCard } from "../lib/types";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

const SIZE: Record<string, number> = { Small: 12, Default: 14, Medium: 16, Large: 20, ExtraLarge: 26 };
const WEIGHT: Record<string, number> = { Lighter: 300, Default: 400, Bolder: 700 };
const COLOR: Record<string, string> = {
  Default: "#242424", Accent: "#5b5fc7", Good: "#237b4b", Warning: "#8a5d00", Attention: "#c4314b", Light: "#ffffff", Dark: "#000000",
};
const SUBTLE: Record<string, string> = {
  Default: "#616161", Accent: "#7f85f5", Good: "#3f8a5e", Warning: "#a3780e", Attention: "#d2556a", Light: "#f0f0f0", Dark: "#424242",
};
const SPACING: Record<string, number> = { None: 0, Small: 4, Default: 8, Medium: 12, Large: 16, ExtraLarge: 24, Padding: 16 };
const CONTAINER_BG: Record<string, string> = {
  default: "transparent", emphasis: "#f5f5f5", good: "#e7f2da", attention: "#fde7e9", warning: "#fff4ce", accent: "#e8ebfa",
};

/** Pull the Adaptive Card out of a Teams webhook body ({type:"message", attachments:[{content}]}) or a bare card. */
export function extractCard(payload: unknown): AdaptiveCard | null {
  if (!isObj(payload)) return null;
  if (payload.type === "AdaptiveCard" && Array.isArray(payload.body)) return payload as unknown as AdaptiveCard;
  const atts = Array.isArray(payload.attachments) ? payload.attachments : [];
  for (const a of atts) {
    if (isObj(a) && isObj(a.content) && a.content.type === "AdaptiveCard") return a.content as unknown as AdaptiveCard;
  }
  if (isObj(payload.content) && payload.content.type === "AdaptiveCard") return payload.content as unknown as AdaptiveCard;
  return null;
}

/** **bold** and [label](https://…) inside TextBlock text — rendered as elements, never as HTML. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*|\[([^\]]+)\]\((https?:[^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<strong key={k++}>{m[1]}</strong>);
    else out.push(<a key={k++} href={m[3]} target="_blank" rel="noreferrer" style={{ color: "#5b5fc7", textDecoration: "underline" }}>{m[2]}</a>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function gap(el: { spacing?: string; separator?: boolean }, first: boolean): CSSProperties {
  if (first) return {};
  const s = SPACING[el.spacing ?? "Default"] ?? 8;
  if (el.separator) return { marginTop: s, paddingTop: s, borderTop: "1px solid #e0e0e0" };
  return { marginTop: s };
}

function columnStyle(width: string | number | undefined): CSSProperties {
  if (typeof width === "number" && Number.isFinite(width)) return { flex: `${width} ${width} 0%`, minWidth: 0 };
  if (typeof width === "string") {
    if (width === "auto") return { flex: "0 0 auto" };
    const px = /^(\d+(?:\.\d+)?)px$/.exec(width);
    if (px) return { flex: "0 0 auto", width: Number(px[1]) };
    const n = Number(width);
    if (width.trim() && Number.isFinite(n)) return { flex: `${n} ${n} 0%`, minWidth: 0 };
  }
  return { flex: "1 1 0%", minWidth: 0 };
}

function ActionButtons({ actions }: { actions: AcAction[] }) {
  const list = actions.filter((a) => isObj(a));
  if (!list.length) return null;
  return (
    <div className="flex flex-wrap gap-2" data-testid="ac-actions">
      {list.map((a, i) => (a.type === "Action.OpenUrl" && typeof a.url === "string" ? (
        <a key={`${a.title}-${i}`} href={a.url} target="_blank" rel="noreferrer" data-testid="ac-action"
          className="inline-flex items-center gap-1.5 rounded border px-3 py-1.5 text-[13px] font-semibold hover:bg-[#f0f0f0] focus-visible:outline-2 focus-visible:outline-[#5b5fc7]"
          style={{ borderColor: "#d1d1d1", color: "#242424", background: "#ffffff" }}>
          {a.title || a.url}
          <ExternalLink size={12} aria-hidden />
        </a>
      ) : (
        <Unknown key={`u-${i}`} el={a} />
      )))}
    </div>
  );
}

function Unknown({ el }: { el: unknown }) {
  const type = isObj(el) && typeof el.type === "string" ? el.type : "unknown";
  let json = "";
  try { json = JSON.stringify(el); } catch { json = String(el); }
  return (
    <pre data-testid="ac-unknown" data-type={type} title={`Unsupported Adaptive Card element: ${type}`}
      className="overflow-hidden text-ellipsis whitespace-pre-wrap break-all rounded border border-dashed px-2 py-1 font-mono text-[10.5px]"
      style={{ borderColor: "#c8c8c8", color: "#616161", background: "#fafafa" }}>
      {json.length > 240 ? `${json.slice(0, 240)}…` : json}
    </pre>
  );
}

function Element({ el, first }: { el: AcElement | Obj; first: boolean }) {
  const e = el as Obj;
  const style = gap(e as { spacing?: string; separator?: boolean }, first);
  switch (e.type) {
    case "TextBlock": {
      const t = el as Extract<AcElement, { type: "TextBlock" }>;
      const color = (t.isSubtle ? SUBTLE : COLOR)[t.color ?? "Default"] ?? COLOR.Default;
      const wrap = t.wrap !== false;
      return (
        <div data-testid="ac-textblock" data-size={t.size ?? "Default"} data-weight={t.weight ?? "Default"} data-color={t.color ?? "Default"}
          style={{ ...style, fontSize: SIZE[t.size ?? "Default"] ?? 14, fontWeight: WEIGHT[t.weight ?? "Default"] ?? 400, color, lineHeight: 1.35,
            whiteSpace: wrap ? "pre-wrap" : "nowrap", overflow: wrap ? undefined : "hidden", textOverflow: wrap ? undefined : "ellipsis", overflowWrap: "anywhere" }}>
          {inline(String(t.text ?? ""))}
        </div>
      );
    }
    case "FactSet": {
      const facts = Array.isArray(e.facts) ? (e.facts as { title: string; value: string }[]) : [];
      return (
        <table data-testid="ac-factset" style={{ ...style, borderCollapse: "collapse", fontSize: 13.5 }}>
          <tbody>
            {facts.map((f, i) => (
              <tr key={`${f.title}-${i}`}>
                <td style={{ fontWeight: 700, paddingRight: 12, paddingBottom: 3, verticalAlign: "top", whiteSpace: "nowrap", color: "#242424" }}>{inline(String(f.title ?? ""))}</td>
                <td style={{ paddingBottom: 3, verticalAlign: "top", color: "#242424", overflowWrap: "anywhere" }}>{inline(String(f.value ?? ""))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    case "ColumnSet": {
      const cols = Array.isArray(e.columns) ? (e.columns as Obj[]) : [];
      return (
        <div data-testid="ac-columnset" style={{ ...style, display: "flex", gap: 10, alignItems: "flex-start" }}>
          {cols.map((c, i) => (
            <div key={i} data-testid="ac-column" data-width={c.width === undefined ? "stretch" : String(c.width)} style={columnStyle(c.width as string | number | undefined)}>
              <Elements items={Array.isArray(c.items) ? (c.items as AcElement[]) : []} />
            </div>
          ))}
        </div>
      );
    }
    case "Container": {
      const st = typeof e.style === "string" ? e.style : "default";
      const bg = CONTAINER_BG[st] ?? "transparent";
      const tinted = bg !== "transparent";
      return (
        <div data-testid="ac-container" data-style={st}
          style={{ ...style, background: bg, padding: tinted ? 10 : 0, borderRadius: tinted ? 4 : 0, marginLeft: e.bleed && tinted ? -12 : undefined, marginRight: e.bleed && tinted ? -12 : undefined }}>
          <Elements items={Array.isArray(e.items) ? (e.items as AcElement[]) : []} />
        </div>
      );
    }
    case "ActionSet":
      return <div style={style}><ActionButtons actions={Array.isArray(e.actions) ? (e.actions as AcAction[]) : []} /></div>;
    default:
      return <div style={style}><Unknown el={el} /></div>;
  }
}

function Elements({ items }: { items: (AcElement | Obj)[] }) {
  return <>{items.map((el, i) => (isObj(el) ? <Element key={i} el={el} first={i === 0} /> : <Unknown key={i} el={el} />))}</>;
}

/** The card itself (white Teams card). Pass a card, or any payload `extractCard` understands. */
export function AdaptiveCardView({ card, className = "" }: { card: AdaptiveCard | unknown; className?: string }) {
  const c = extractCard(card);
  if (!c) {
    return (
      <div className={`teams-card p-3 ${className}`} data-testid="ac-card" data-empty="true">
        <Unknown el={card} />
      </div>
    );
  }
  return (
    <div className={`teams-card p-3.5 ${className}`} data-testid="ac-card" data-version={c.version}>
      <Elements items={Array.isArray(c.body) ? c.body : []} />
      {Array.isArray(c.actions) && c.actions.length > 0 && (
        <div style={{ marginTop: 12 }}><ActionButtons actions={c.actions} /></div>
      )}
    </div>
  );
}

/** A Teams-channel-like frame around a card: bot avatar, bot name, channel (target) and timestamp. */
export function TeamsFrame({ target, at, children, botName = "Revenue Updates bot" }: { target: string; at: string | null; children: ReactNode; botName?: string }) {
  return (
    <div className="teams-frame rounded-lg p-3" data-testid="teams-frame">
      <div className="mb-2 flex items-center justify-between gap-2 border-b pb-2 text-[12px]" style={{ borderColor: "#e0e0e0", color: "#616161" }}>
        <span className="truncate font-semibold" style={{ color: "#242424" }} data-testid="teams-channel"># {target}</span>
        <span>Microsoft Teams preview</span>
      </div>
      <div className="flex gap-2.5">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-bold text-white" style={{ background: "#5b5fc7" }} aria-hidden>RU</span>
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-baseline gap-2 text-[12px]">
            <span className="font-semibold" style={{ color: "#242424" }}>{botName}</span>
            <span className="rounded px-1 text-[10px] font-semibold" style={{ background: "#e8ebfa", color: "#5b5fc7" }}>Bot</span>
            {at && <span style={{ color: "#616161" }}>{new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" })} UTC</span>}
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}
