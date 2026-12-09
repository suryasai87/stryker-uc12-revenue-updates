import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ADMIN_ME, JOB_RUN_RUNNING, PIPELINES, VIEWER_ME } from "../../test/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import Pipelines, { dagLayout, lastSundays, RUN_POLL_MS } from "./Pipelines";

const routes = (over: Record<string, unknown> = {}) => ({ "/api/me": env(ADMIN_ME), "/api/pipelines": env(PIPELINES, "live"), ...over });

describe("Pipelines", () => {
  it("shows the job, its paused schedule, the task DAG, runs, DQ checks and UC tables", async () => {
    stubFetch(routes());
    renderWithApp(<Pipelines />);
    const job = await screen.findByTestId("job-card");
    expect(within(job).getByTestId("job-link")).toHaveAttribute("href", PIPELINES.job.url);
    expect(within(job).getByTestId("job-link")).toHaveAttribute("target", "_blank");
    expect(screen.getByTestId("job-schedule")).toHaveTextContent("0 0 7 ? * MON");
    expect(screen.getByTestId("job-schedule")).toHaveTextContent("PAUSED");
    const dag = screen.getByTestId("task-dag");
    expect(within(dag).getAllByTestId("flow-node").map((n) => n.getAttribute("data-node"))).toEqual(["validate_sources", "build_silver", "build_gold", "publish_digest"]);
    expect(within(dag).getAllByTestId("flow-edge")).toHaveLength(3);
    const run = within(screen.getByTestId("runs-table")).getAllByTestId("data-row")[0];
    expect(run).toHaveTextContent("918273645");
    expect(run).toHaveTextContent("schedule");
    expect(run).toHaveTextContent("12 min 00 s");
    expect(within(run).getByRole("link", { name: "dg-2026-W49" })).toHaveAttribute("href", "/history/dg-2026-W49");
    expect(screen.getByTestId("dq-table")).toHaveTextContent("every line maps to a golden channel");
    expect(screen.getByTestId("uc-tables")).toHaveTextContent("1,248");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "live");
  });

  it("Run now is hidden without the run_job permission", async () => {
    stubFetch(routes({ "/api/me": env(VIEWER_ME) }));
    renderWithApp(<Pipelines />);
    expect(await screen.findByTestId("run-now-hidden")).toBeInTheDocument();
    expect(screen.queryByTestId("run-now-button")).toBeNull();
  });

  it("a 409 says a run is already active", async () => {
    stubFetch(routes({ "POST /api/pipelines/run": { __status: 409, __body: { detail: "A run of the weekly job is already active (run 918273690).", code: "conflict" } } }));
    renderWithApp(<Pipelines />);
    fireEvent.click(await screen.findByTestId("run-now-button"));
    expect(await screen.findByTestId("run-error")).toHaveTextContent("already active (run 918273690)");
  });

  it("Run now sends the chosen week, polls every 5 s and links the published digest", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let polls = 0;
    const done = { ...JOB_RUN_RUNNING, state: "TERMINATED", result_state: "SUCCESS", digest_id: "dg-2026-W49", duration_s: 610,
      tasks: JOB_RUN_RUNNING.tasks.map((t) => ({ ...t, state: "TERMINATED", result_state: "SUCCESS", duration_s: 40 })) };
    const { bodies } = stubFetch(routes({
      "POST /api/pipelines/run": { run: JOB_RUN_RUNNING },
      "/api/pipelines/runs/918273700": () => { polls += 1; return env(polls > 1 ? done : JOB_RUN_RUNNING, "live"); },
    }));
    renderWithApp(<Pipelines />);
    const select = await screen.findByTestId("as-of-select");
    const options = within(select).getAllByRole("option").map((o) => o.getAttribute("value"));
    expect(options[0]).toBe("auto");
    expect(options).toHaveLength(7);
    fireEvent.change(select, { target: { value: options[1] } });
    fireEvent.click(screen.getByTestId("run-now-button"));
    const progress = await screen.findByTestId("run-progress");
    expect(progress).toHaveAttribute("data-state", "RUNNING");
    expect(within(progress).getAllByTestId("run-task")).toHaveLength(4);
    expect(bodies.find((b) => b.url === "/api/pipelines/run")!.body).toEqual({ as_of_week: options[1] });
    expect(screen.getByTestId("run-now-button")).toBeDisabled();

    await act(async () => { await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50); });
    await act(async () => { await vi.advanceTimersByTimeAsync(RUN_POLL_MS + 50); });
    await waitFor(() => expect(screen.getByTestId("run-progress")).toHaveAttribute("data-state", "TERMINATED"));
    expect(polls).toBe(2);
    expect(screen.getByTestId("digest-published")).toHaveTextContent("Digest published → open Weekly Update");
    expect(within(screen.getByTestId("digest-published")).getByRole("link")).toHaveAttribute("href", "/weekly");
  });

  it("lists the six Sundays before today and lays the DAG out by dependency depth", () => {
    expect(lastSundays(6, new Date("2026-12-09T12:00:00Z"))).toEqual(["2026-12-06", "2026-11-29", "2026-11-22", "2026-11-15", "2026-11-08", "2026-11-01"]);
    expect(lastSundays(2, new Date("2026-12-06T08:00:00Z"))).toEqual(["2026-11-29", "2026-11-22"]);
    const d = dagLayout([
      { task_key: "a", depends_on: [], description: "", kind: "python" },
      { task_key: "b", depends_on: ["a"], description: "", kind: "sql" },
      { task_key: "c", depends_on: ["a"], description: "", kind: "sql" },
      { task_key: "d", depends_on: ["b", "c"], description: "", kind: "python" },
    ]);
    const x = Object.fromEntries(d.nodes.map((n) => [n.id, n.x]));
    expect(x.b).toBe(x.c);
    expect(x.d).toBeGreaterThan(x.b);
    expect(d.edges).toHaveLength(4);
  });
});
