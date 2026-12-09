import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ADMIN_ME, CHAT_DONE, CHAT_RUNNING } from "../../test/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import Chat from "./Chat";

const POLL = { timeout: 5000 };
const SUGG = { genie_space_id: "01f1aa00", genie_url: "https://example.cloud.databricks.com/genie/rooms/01f1aa00", questions: ["Top 5 APAC channels by net revenue this quarter", "Which channels had credit memos above $20k?"] };

const routes = (over: Record<string, unknown> = {}) => ({
  "/api/me": env(ADMIN_ME),
  "/api/chat/threads": env([{ thread_id: "th-0", title: "Credit memos in EEMEA", last_at: "2026-12-06T10:00:00Z", messages: 2 }], "lakebase"),
  "/api/chat/threads/th-0": env([{ ...CHAT_DONE, message_id: "cm-0", thread_id: "th-0", question: "Credit memos in EEMEA", source: "genie" }]),
  "/api/chat/suggestions": env(SUGG, "live"),
  ...over,
});

describe("Chat", () => {
  it("asks, polls the RUNNING message to COMPLETED and shows the answer, SQL, table and re-run badge", async () => {
    let polls = 0;
    const { bodies } = stubFetch(routes({
      "POST /api/chat/ask": { message: CHAT_RUNNING },
      "/api/chat/messages/cm-1": () => { polls += 1; return env(polls > 1 ? CHAT_DONE : CHAT_RUNNING, "live"); },
    }));
    renderWithApp(<Chat />, { route: "/chat" });
    fireEvent.click(await screen.findByText(SUGG.questions[0]));
    expect(screen.getByTestId("chat-input")).toHaveValue(SUGG.questions[0]);
    fireEvent.click(screen.getByTestId("chat-send"));
    expect(await screen.findByTestId("chat-running")).toBeInTheDocument();
    expect(bodies.find((b) => b.url === "/api/chat/ask")!.body).toEqual({ question: SUGG.questions[0] });

    expect(await screen.findByTestId("chat-answer", {}, POLL)).toHaveTextContent("Meridian Surgical Supply Pty Ltd leads APAC");
    expect(polls).toBeGreaterThanOrEqual(2);
    expect(screen.getByTestId("chat-source")).toHaveTextContent("Genie SQL re-run on warehouse");
    expect(screen.getByTestId("chat-sql-text")).toHaveTextContent("FROM gold_weekly_channel_revenue");
    expect(within(screen.getByTestId("chat-sql")).getByTestId("copy-button")).toBeInTheDocument();
    const rows = within(screen.getByTestId("chat-result")).getAllByTestId("chat-row");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("2,330,000");
    expect(screen.getByTestId("chat-row-count")).toHaveTextContent("3 rows");
    expect(screen.getByTestId("open-in-genie")).toHaveAttribute("href", SUGG.genie_url);
  }, 12_000);

  it("keeps the thread id for follow-ups", async () => {
    const { bodies } = stubFetch(routes({
      "POST /api/chat/ask": (_u: string, init?: RequestInit) => {
        const b = JSON.parse(String(init?.body)) as { question: string; thread_id?: string };
        return { message: { ...CHAT_DONE, message_id: `cm-${b.question.length}`, thread_id: "th-1", question: b.question } };
      },
    }));
    renderWithApp(<Chat />, { route: "/chat" });
    const input = await screen.findByTestId("chat-input");
    fireEvent.change(input, { target: { value: "Top APAC channels" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    await screen.findByText("Top APAC channels");
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "And in EEMEA?" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    await screen.findByText("And in EEMEA?");
    const asks = bodies.filter((b) => b.url === "/api/chat/ask").map((b) => b.body);
    expect(asks).toEqual([{ question: "Top APAC channels" }, { question: "And in EEMEA?", thread_id: "th-1" }]);
  });

  it("?q= pre-fills and asks once", async () => {
    const { calls } = stubFetch(routes({ "POST /api/chat/ask": { message: { ...CHAT_DONE, source: "genie" } } }));
    renderWithApp(<Chat />, { route: "/chat?q=Top%205%20APAC%20channels" });
    expect(await screen.findByTestId("chat-answer")).toBeInTheDocument();
    expect(screen.getByTestId("chat-source")).toHaveTextContent("Genie");
    await waitFor(() => expect(screen.getByTestId("location")).toHaveAttribute("data-path", "/chat"));
    expect(calls.filter((c) => c === "POST /api/chat/ask")).toHaveLength(1);
  });

  it("opens a past thread and shows a FAILED message and an ask error inline", async () => {
    stubFetch(routes({
      "/api/chat/threads/th-0": env([{ ...CHAT_RUNNING, message_id: "cm-9", thread_id: "th-0", status: "FAILED", error: "Genie could not answer: the space is not shared with the app" , view_note: "Rows filtered to APAC for the Regional Lead view" }]),
      "POST /api/chat/ask": { __status: 503, __body: { detail: "Genie is not configured for this deployment", code: "store_unavailable" } },
    }));
    renderWithApp(<Chat />, { route: "/chat" });
    fireEvent.click(await screen.findByTestId("thread-item"));
    expect(await screen.findByText(/Genie could not answer/)).toBeInTheDocument();
    expect(screen.getByTestId("chat-view-note")).toHaveTextContent("Rows filtered to APAC");
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "anything" } });
    fireEvent.click(screen.getByTestId("chat-send"));
    expect(await screen.findByTestId("chat-error")).toHaveTextContent("Genie is not configured");
  });
});
