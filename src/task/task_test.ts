import {
  assertEquals,
  assertMatch,
  assertRejects,
  assertThrows,
} from "@std/assert";
import type { TaskState } from "./task.ts";
import { join } from "@std/path";
import { readJsonc } from "../json.ts";
import {
  createTask,
  listTasks,
  readTask,
  taskDir,
  taskId,
  TRANSITIONS,
  transitionTask,
} from "./task.ts";

const NOW = new Date(2026, 11, 19, 14, 55);
const WORKER = { socket_path: "/s1", pane_id: "w1:p2" };

Deno.test("taskId() formats T-YYYYMMDD-HHMM-<name> and rejects unsafe names", () => {
  assertEquals(taskId("coder", NOW), "T-20261219-1455-coder");
  assertThrows(() => taskId("../x", NOW), Error, "Invalid task name");
});

Deno.test("createTask() writes a queued task with a unique marker and refuses a duplicate id", async () => {
  const data = await Deno.makeTempDir();
  const task = await createTask(data, {
    name: "coder",
    project_id: "a",
    now: NOW,
  });
  assertEquals([task.id, task.state, task.worker], [
    "T-20261219-1455-coder",
    "queued",
    null,
  ]);
  assertMatch(task.marker, /^DONE T-20261219-1455-coder [0-9a-f]{8}$/);
  assertEquals(task.last_transition, {
    seq: 0,
    from: null,
    to: "queued",
    at: NOW.toISOString(),
  });
  assertEquals(await readTask(data, task.id), task);
  await assertRejects(
    () => createTask(data, { name: "coder", project_id: "a", now: NOW }),
    Error,
    "already exists",
  );
});

Deno.test("transitionTask() persists the happy path and fix loops, and the state survives re-read", async () => {
  const data = await Deno.makeTempDir();
  const { id } = await createTask(data, {
    name: "coder",
    project_id: "a",
    now: NOW,
  });
  const path: TaskState[] = [
    "coding",
    "checks",
    "coding",
    "checks",
    "review",
    "coding",
    "checks",
    "review",
    "done",
  ];
  for (const to of path) {
    const r = await transitionTask(data, { id, to, worker: WORKER });
    assertEquals(r.ok, true);
  }
  const task = await readTask(data, id);
  assertEquals([
    task.state,
    task.last_transition.seq,
    task.last_transition.from,
  ], ["done", path.length, "review"]);
  assertEquals(task.worker, WORKER);
  assertEquals(await listTasks(data), [task]);
});

Deno.test("transitionTask() rejects every illegal transition and leaves the file unchanged", async () => {
  const data = await Deno.makeTempDir();
  const states = Object.keys(TRANSITIONS) as TaskState[];
  for (const from of states) {
    for (const to of states.filter((s) => !TRANSITIONS[from].includes(s))) {
      const { id } = await createTask(data, {
        name: `${from}-${to}`,
        project_id: "a",
        now: NOW,
      });
      await reach(data, id, from);
      const before = await readTask(data, id);
      const r = await transitionTask(data, { id, to });
      assertEquals(r.ok, false, `${from} → ${to}`);
      assertEquals(await readTask(data, id), before);
    }
  }
});

/** Drives a fresh task into `state` along legal transitions. */
async function reach(
  data: string,
  id: string,
  state: TaskState,
): Promise<void> {
  const route: Record<TaskState, TaskState[]> = {
    queued: [],
    coding: ["coding"],
    checks: ["coding", "checks"],
    review: ["coding", "checks", "review"],
    done: ["coding", "checks", "review", "done"],
    blocked: ["blocked"],
  };
  for (const to of route[state]) await transitionTask(data, { id, to });
}

Deno.test("transitionTask() refuses a stale seq, so out-of-order events cannot move the task", async () => {
  const data = await Deno.makeTempDir();
  const { id } = await createTask(data, {
    name: "coder",
    project_id: "a",
    now: NOW,
  });
  await transitionTask(data, { id, to: "coding", worker: WORKER }); // seq 1
  await transitionTask(data, { id, to: "checks" }); // seq 2
  const late = await transitionTask(data, { id, to: "blocked", seq: 1 });
  assertEquals(late.ok, false);
  assertEquals((await readTask(data, id)).state, "checks");
  assertEquals(
    (await transitionTask(data, { id, to: "review", seq: 2 })).ok,
    true,
  );
});

Deno.test("transitionTask() lets exactly one of two concurrent same-seq calls win", async () => {
  const data = await Deno.makeTempDir();
  for (let i = 0; i < 10; i++) {
    const { id } = await createTask(data, {
      name: `race-${i}`,
      project_id: "a",
      now: NOW,
    });
    await transitionTask(data, { id, to: "coding" }); // seq 1
    const results = await Promise.all([
      transitionTask(data, { id, to: "checks", seq: 1 }),
      transitionTask(data, { id, to: "blocked", seq: 1 }),
    ]);
    const won = results.filter((r) => r.ok);
    assertEquals(won.length, 1);
    const task = await readTask(data, id);
    assertEquals([task.state, task.last_transition.seq], [
      won[0].task.state,
      2,
    ]);
    assertEquals(await readJsonc(join(taskDir(data, id), "status.json")), task);
  }
});

Deno.test("listTasks() skips task directories without status.json", async () => {
  const data = await Deno.makeTempDir();
  assertEquals(await listTasks(data), []);
  await Deno.mkdir(`${data}/tasks/notes`, { recursive: true });
  const task = await createTask(data, {
    name: "coder",
    project_id: "a",
    now: NOW,
  });
  assertEquals(await listTasks(data), [task]);
});
