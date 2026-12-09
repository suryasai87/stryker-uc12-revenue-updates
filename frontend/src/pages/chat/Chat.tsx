import { AnimatePresence, motion } from "framer-motion";
import { Code2, Database, ExternalLink, LoaderCircle, MessageSquarePlus, MessagesSquare, SendHorizontal, Sparkles, TriangleAlert } from "lucide-react";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Card } from "../../components/Card";
import { CopyButton } from "../../components/CopyButton";
import { EmptyState } from "../../components/EmptyState";
import { InlineError, INPUT } from "../../components/Field";
import { PageHeader } from "../../components/PageHeader";
import { Skeleton } from "../../components/Skeleton";
import { Button } from "../../components/ui";
import { useApi } from "../../hooks/useApi";
import { usePoll } from "../../hooks/usePoll";
import { apiGet, apiPost, errorText, isEnvelope } from "../../lib/api";
import { ago, num } from "../../lib/format";
import type { ChatMessage } from "../../lib/types";

export const CHAT_POLL_MS = 1500;

export interface ThreadSummary { thread_id: string; title: string; last_at: string; messages: number }
export interface Suggestions { genie_space_id: string | null; genie_url: string | null; questions: string[] }

const unwrap = <T,>(body: unknown): T | null => (isEnvelope(body) ? (body.data as T) : (body as T | null));

function cell(v: string | number | null): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString("en-US") : v.toLocaleString("en-US", { maximumFractionDigits: 4 });
  return String(v);
}

function SourceBadge({ source }: { source: ChatMessage["source"] }) {
  if (!source) return null;
  const rerun = source === "warehouse_rerun";
  return (
    <span data-testid="chat-source" data-source={source}
      title={rerun ? "Genie wrote the SQL; its result came back empty for the app's identity, so the app re-ran the same SQL on the SQL warehouse" : "Answered by the Genie space"}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-px text-ui-2xs font-bold ${rerun ? "border-info/40 bg-info/10 text-info" : "border-violet/40 bg-violet/10 text-violet"}`}>
      {rerun ? <Database size={11} aria-hidden /> : <Sparkles size={11} aria-hidden />}
      {rerun ? "Genie SQL re-run on warehouse" : "Genie"}
    </span>
  );
}

function ResultTable({ m }: { m: ChatMessage }) {
  const cols = Array.isArray(m.columns) ? m.columns : [];
  const rows = Array.isArray(m.rows) ? m.rows : [];
  if (!cols.length) return null;
  const numeric = cols.map((_, j) => rows.length > 0 && rows.every((r) => r[j] === null || r[j] === undefined || typeof r[j] === "number"));
  return (
    <div className="space-y-1" data-testid="chat-result">
      <div className="max-h-72 overflow-auto rounded-lg border border-border/80">
        <table className="w-full border-collapse text-ui-xs">
          <caption className="sr-only">Query result</caption>
          <thead className="sticky top-0 bg-card/95">
            <tr>{cols.map((c, j) => <th key={c} scope="col" className={`whitespace-nowrap border-b border-border px-2.5 py-1.5 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground ${numeric[j] ? "text-right" : "text-left"}`}>{c}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className="border-b border-border/50 last:border-0" data-testid="chat-row">
                {cols.map((c, j) => <td key={c} className={`px-2.5 py-1.5 ${typeof r[j] === "number" ? "text-right font-mono tabular-nums" : ""}`}>{cell(r[j] ?? null)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-ui-2xs text-muted-foreground" data-testid="chat-row-count">
        {num(m.row_count)} {m.row_count === 1 ? "row" : "rows"}{m.row_count > rows.length ? ` · first ${rows.length} shown` : ""}
      </div>
    </div>
  );
}

function SqlBlock({ sql }: { sql: string }) {
  return (
    <details className="group rounded-lg border border-border/80 bg-background/50" data-testid="chat-sql">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-2.5 py-1.5 text-ui-2xs font-bold uppercase tracking-wide text-muted-foreground hover:text-foreground">
        <span className="inline-flex items-center gap-1.5"><Code2 size={12} aria-hidden /> Generated SQL</span>
        <span className="font-normal normal-case group-open:hidden">show</span>
        <span className="hidden font-normal normal-case group-open:inline">hide</span>
      </summary>
      <div className="border-t border-border/80 p-2.5">
        <div className="mb-1.5 flex justify-end"><CopyButton text={sql} label="Copy SQL" /></div>
        <pre className="overflow-x-auto whitespace-pre font-mono text-ui-2xs leading-relaxed" data-testid="chat-sql-text">{sql}</pre>
      </div>
    </details>
  );
}

function MessageView({ m }: { m: ChatMessage }) {
  return (
    <motion.li initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35, ease: "easeOut" }} className="space-y-2"
      data-testid="chat-message" data-status={m.status}>
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-primary/15 px-3.5 py-2 text-ui-sm" data-testid="chat-question">
          {m.question}
          <div className="mt-0.5 text-right text-ui-2xs text-muted-foreground">{m.actor} · {ago(m.at)}</div>
        </div>
      </div>
      <div className="glass max-w-[95%] space-y-2.5 rounded-2xl rounded-bl-sm px-3.5 py-3">
        {m.status === "RUNNING" ? (
          <div className="flex items-center gap-2 text-ui-sm text-muted-foreground" data-testid="chat-running"><LoaderCircle size={14} className="animate-spin" /> Genie is working on it…</div>
        ) : m.status === "FAILED" ? (
          <div className="flex items-start gap-2 text-ui-sm text-destructive" role="alert"><TriangleAlert size={14} className="mt-0.5 shrink-0" /> {m.error ?? "The question could not be answered."}</div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2"><SourceBadge source={m.source} /></div>
            {m.answer_text && <p className="whitespace-pre-wrap text-ui-sm leading-relaxed" data-testid="chat-answer">{m.answer_text}</p>}
            {m.sql && <SqlBlock sql={m.sql} />}
            <ResultTable m={m} />
          </>
        )}
        {m.view_note && <p className="rounded-md border border-info/35 bg-info/8 px-2 py-1 text-ui-2xs text-info" data-testid="chat-view-note">{m.view_note}</p>}
      </div>
    </motion.li>
  );
}

export default function Chat() {
  const [params, setParams] = useSearchParams();
  const threads = useApi<ThreadSummary[]>("/chat/threads");
  const sugg = useApi<Suggestions>("/chat/suggestions");
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [input, setInput] = useState(() => params.get("q") ?? "");
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const autoAsked = useRef(false);
  const end = useRef<HTMLDivElement | null>(null);

  const openThread = async (id: string) => {
    setThreadId(id);
    setErr(null);
    setLoadingThread(true);
    try {
      const body = await apiGet<unknown>(`/chat/threads/${encodeURIComponent(id)}`);
      const list = unwrap<ChatMessage[]>(body);
      setMessages(Array.isArray(list) ? list : []);
    } catch (e) {
      setErr(errorText(e));
      setMessages([]);
    } finally {
      setLoadingThread(false);
    }
  };

  const newThread = () => {
    setThreadId(null);
    setMessages([]);
    setErr(null);
  };

  const ask = useCallback(async (question: string, thread: string | null) => {
    const q = question.trim();
    if (!q) return;
    setAsking(true);
    setErr(null);
    try {
      const res = await apiPost<{ message: ChatMessage }>("/chat/ask", thread ? { question: q, thread_id: thread } : { question: q });
      const m = res?.message;
      if (m) {
        setMessages((ms) => [...ms, m]);
        setThreadId(m.thread_id);
      }
      setInput("");
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setAsking(false);
    }
  }, []);

  // ?q=<question> (from a follow-up chip) pre-fills the box and asks once
  useEffect(() => {
    const q = params.get("q");
    if (!q || autoAsked.current) return;
    autoAsked.current = true;
    setParams({}, { replace: true });
    void ask(q, null);
  }, [params, setParams, ask]);

  const running = useMemo(() => messages.filter((m) => m.status === "RUNNING"), [messages]);
  usePoll(async () => {
    for (const m of running) {
      const body = await apiGet<unknown>(`/chat/messages/${encodeURIComponent(m.message_id)}`);
      const next = unwrap<ChatMessage>(body);
      if (next && next.message_id) {
        setMessages((ms) => ms.map((x) => (x.message_id === next.message_id ? next : x)));
        if (next.status !== "RUNNING") threads.reload();
      }
    }
  }, CHAT_POLL_MS, running.length > 0);

  // keep the newest message and the input in view: scroll only the app's own scroll container, never the document
  useEffect(() => {
    const box = end.current?.closest("main");
    if (box && messages.length && typeof box.scrollTo === "function") {
      box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
    }
  }, [messages.length]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(input, threadId);
  };

  const list = Array.isArray(threads.data) ? threads.data : [];
  const questions = Array.isArray(sugg.data?.questions) ? sugg.data!.questions : [];
  const genieUrl = sugg.data?.genie_url ?? null;

  return (
    <div className="space-y-4" data-testid="chat-page">
      <PageHeader eyebrow="Updates" title="Chat" icon={<MessagesSquare size={18} />} meta={threads.error ? sugg : threads}
        why="Ask the follow-up questions the weekly update raises. Genie writes the SQL over the same governed gold tables; you see the SQL, the rows and any filtering applied to your view."
        actions={genieUrl ? (
          <a href={genieUrl} target="_blank" rel="noreferrer" data-testid="open-in-genie"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-ui-xs font-semibold hover:bg-accent">
            Open in Genie <ExternalLink size={12} aria-hidden />
          </a>
        ) : undefined} />
      <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        <Card title="Threads" delay={1} testId="chat-threads" actions={<Button size="sm" icon={<MessageSquarePlus size={13} />} onClick={newThread} data-testid="new-thread">New</Button>}>
          {threads.loading && !list.length ? <div className="space-y-2"><Skeleton className="h-8" /><Skeleton className="h-8" /></div>
            : !list.length ? <p className="text-ui-xs text-muted-foreground">No threads yet — ask a question to start one.</p>
            : (
              <ul className="space-y-1">
                {list.map((t) => (
                  <li key={t.thread_id}>
                    <button type="button" onClick={() => openThread(t.thread_id)} aria-current={t.thread_id === threadId ? "true" : undefined} data-testid="thread-item"
                      className={`w-full rounded-lg px-2.5 py-2 text-left hover:bg-accent ${t.thread_id === threadId ? "bg-primary/12" : ""}`}>
                      <span className="line-clamp-2 block text-ui-xs font-semibold">{t.title}</span>
                      <span className="block text-ui-2xs text-muted-foreground">{t.messages} {t.messages === 1 ? "message" : "messages"} · {ago(t.last_at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </Card>

        <Card delay={2} testId="chat-conversation" bodyClassName="flex min-h-[420px] flex-col gap-3">
          <div className="min-h-0 flex-1 space-y-4">
            {loadingThread ? <div className="space-y-2" role="status" aria-label="Loading the thread"><Skeleton className="h-10 w-2/3" /><Skeleton className="h-24" /></div>
              : messages.length === 0 ? (
                <EmptyState icon={<Sparkles size={22} />} title="Ask about channel revenue"
                  message="Questions run against the governed gold tables through the Genie space; rows are filtered to the regions your view may see." />
              ) : (
                <ol className="space-y-4" aria-label="Conversation">
                  <AnimatePresence initial={false}>
                    {messages.map((m) => <MessageView key={m.message_id} m={m} />)}
                  </AnimatePresence>
                </ol>
              )}
            <div ref={end} />
          </div>

          {questions.length > 0 && (
            <div className="flex flex-wrap gap-1.5" data-testid="suggestions" aria-label="Suggested questions">
              {questions.map((q) => (
                <button key={q} type="button" onClick={() => setInput(q)} data-testid="suggestion"
                  className="rounded-full border border-border bg-card/60 px-2.5 py-1 text-left text-ui-2xs font-semibold text-muted-foreground hover:border-primary/50 hover:text-foreground">
                  {q}
                </button>
              ))}
            </div>
          )}
          <InlineError text={err} testId="chat-error" />
          <form onSubmit={submit} className="flex items-end gap-2" data-testid="chat-form">
            <label className="min-w-0 flex-1">
              <span className="sr-only">Your question</span>
              <textarea value={input} onChange={(e) => setInput(e.target.value)} rows={2} placeholder="e.g. Which APAC distributors had credit memos above $20k this quarter?"
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(input, threadId); } }}
                className={`${INPUT} resize-none`} data-testid="chat-input" name="question" />
            </label>
            <Button type="submit" variant="primary" icon={asking ? <LoaderCircle size={14} className="animate-spin" /> : <SendHorizontal size={14} />} disabled={asking || !input.trim()} data-testid="chat-send">
              Ask
            </Button>
          </form>
          {threadId && <p className="text-ui-2xs text-muted-foreground">Follow-ups stay in thread <span className="font-mono">{threadId}</span>.</p>}
        </Card>
      </div>
    </div>
  );
}
