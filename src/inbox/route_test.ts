import { assertEquals } from "@std/assert";
import type { WorkspaceMapping } from "../herdr/state.ts";
import type { Task } from "../task/task.ts";
import { routeEvent } from "./route.ts";

const LEAD: WorkspaceMapping = {
  socket_path: "/s1",
  workspace_id: "w1",
  lead_pane_id: "w1:p1",
  project_id: "a",
  lead_session_id: null,
};

function task(
  id: string,
  worker: Task["worker"],
  state: Task["state"] = "coding",
  updated_at = "2026-12-19T10:00:00Z",
): Task {
  return {
    id,
    project_id: "a",
    state,
    marker: `DONE ${id}`,
    created_at: updated_at,
    updated_at,
    last_transition: { seq: 1, from: "queued", to: state, at: updated_at },
    worker,
  };
}

const T1 = task("T-1", { socket_path: "/s1", pane_id: "w1:p2" });
const ctx = { mappings: [LEAD], tasks: [T1] };

Deno.test("routeEvent() records idle, done and blocked from a known worker pane", () => {
  const ev = { socket_path: "/s1", pane_id: "w1:p2" };
  assertEquals(routeEvent({ ...ev, agent_status: "idle" }, ctx), {
    action: "record",
    task: T1,
    signal: "settled",
  });
  assertEquals(routeEvent({ ...ev, agent_status: "done" }, ctx), {
    action: "record",
    task: T1,
    signal: "settled",
  });
  assertEquals(routeEvent({ ...ev, agent_status: "blocked" }, ctx), {
    action: "record",
    task: T1,
    signal: "blocked",
  });
});

Deno.test("routeEvent() ignores unknown and working statuses, Lead panes and unknown panes", () => {
  const ignored = [
    { socket_path: "/s1", pane_id: "w1:p2", agent_status: "unknown" },
    { socket_path: "/s1", pane_id: "w1:p2", agent_status: "working" },
    { socket_path: "/s1", pane_id: "w1:p1", agent_status: "done" },
    { socket_path: "/s1", pane_id: "w1:p9", agent_status: "done" },
  ];
  for (const ev of ignored) assertEquals(routeEvent(ev, ctx).action, "ignore");
});

Deno.test("routeEvent() keys on socket and pane: the same pane id on another server is distinct", () => {
  const other = task("T-2", { socket_path: "/s2", pane_id: "w1:p1" });
  const ctx2 = { mappings: [LEAD], tasks: [T1, other] };
  assertEquals(
    routeEvent(
      { socket_path: "/s2", pane_id: "w1:p2", agent_status: "done" },
      ctx2,
    ).action,
    "ignore",
  );
  assertEquals(
    routeEvent(
      { socket_path: "/s2", pane_id: "w1:p1", agent_status: "done" },
      ctx2,
    ),
    { action: "record", task: other, signal: "settled" },
  );
});

Deno.test("routeEvent() skips done tasks and picks the latest open task on a reused pane", () => {
  const w = { socket_path: "/s1", pane_id: "w1:p3" };
  const old = task("T-old", w, "done", "2026-12-19T09:00:00Z");
  const blocked = task("T-a", w, "blocked", "2026-12-19T10:00:00Z");
  const fresh = task("T-b", w, "review", "2026-12-19T11:00:00Z");
  const ev = { ...w, agent_status: "idle" };
  assertEquals(routeEvent(ev, { mappings: [], tasks: [old] }).action, "ignore");
  assertEquals(routeEvent(ev, { mappings: [], tasks: [old, fresh, blocked] }), {
    action: "record",
    task: fresh,
    signal: "settled",
  });
});
