import { assertEquals, assertMatch } from "@std/assert";
import { join } from "@std/path";
import type { TaskState } from "./task.ts";
import { callerLead, createTask, readTask, taskDir, TRANSITIONS, transitionTask } from "./task.ts";

const NOW = new Date(2026, 11, 19, 14, 55);
const WORKER = { socket_path: "/s1", pane_id: "w1:p2" };

async function withState(run: () => Promise<void>): Promise<void> {
  const dir = await Deno.makeTempDir();
  const home = Deno.env.get("HOME")!;
  Deno.env.set("HOME", dir);
  try {
    await run();
  } finally {
    Deno.env.set("HOME", home);
  }
}

Deno.test("transitionTask() applies legal moves and rejects every illegal one unchanged", async () => {
  await withState(async () => {
    const { id } = await createTask({
      name: "legal",
      project_id: "a",
      now: NOW,
    });
    assertEquals((await readTask(id)).round, 1);
    const path: TaskState[] = [
      "coding",
      "checks",
      "coding",
      "checks",
      "review",
      "done",
    ];
    for (const to of path) {
      assertEquals((await transitionTask(id, { to })).ok, true);
    }
    assertEquals((await readTask(id)).state, "done");

    const states = Object.keys(TRANSITIONS) as TaskState[];
    for (const from of states) {
      for (const to of states.filter((s) => !TRANSITIONS[from].includes(s))) {
        const { id } = await createTask({
          name: `${from}-${to}`,
          project_id: "a",
          now: NOW,
        });
        await reach(id, from);
        const before = await readTask(id);
        const result = await transitionTask(id, { to });
        assertEquals(result.ok, false, `${from} → ${to}`);
        assertEquals(await readTask(id), before);
      }
    }
  });
});

async function reach(id: string, state: TaskState): Promise<void> {
  const route: Record<TaskState, TaskState[]> = {
    queued: [],
    coding: ["coding"],
    checks: ["coding", "checks"],
    review: ["coding", "checks", "review"],
    done: ["coding", "checks", "review", "done"],
    blocked: ["blocked"],
  };
  for (const to of route[state]) await transitionTask(id, { to });
}

Deno.test("callerLead() reads the OpenCode session that ran the command and is null outside OpenCode", () => {
  const env = (values: Record<string, string>) => ({ get: (name: string) => values[name] });
  assertEquals(callerLead(env({ OPENCODE_SESSION_ID: "ses_chat" })), { session_id: "ses_chat" });
  assertEquals(callerLead(env({})), null);
  assertEquals(callerLead(env({ OPENCODE_SESSION_ID: "" })), null);
});

Deno.test("transitionTask() saves the caller's chat and keeps it when a later call has none", async () => {
  await withState(async () => {
    const { id } = await createTask({ name: "lead", project_id: "a", now: NOW });
    await transitionTask(id, { to: "coding", lead: { session_id: "ses_one" } });
    assertEquals((await readTask(id)).lead, { session_id: "ses_one" });

    await transitionTask(id, { to: "checks", lead: null });
    assertEquals((await readTask(id)).lead, { session_id: "ses_one" });

    await transitionTask(id, { to: "coding", lead: { session_id: "ses_two" } });
    assertEquals((await readTask(id)).lead, { session_id: "ses_two" });
  });
});

Deno.test("readTask() loads a status file without a lead", async () => {
  await withState(async () => {
    const { id } = await createTask({ name: "old", project_id: "a", now: NOW });
    const path = join(taskDir(id), "status.json");
    const stored = JSON.parse(await Deno.readTextFile(path));
    delete stored.lead;
    await Deno.writeTextFile(path, JSON.stringify(stored));

    assertEquals((await readTask(id)).lead, undefined);
    await transitionTask(id, { to: "coding", lead: { session_id: "ses_new" } });
    assertEquals((await readTask(id)).lead, { session_id: "ses_new" });
  });
});

Deno.test("transitionTask() rejects a second open task on the same socket and pane", async () => {
  await withState(async () => {
    const first = await createTask({
      name: "first",
      project_id: "a",
      now: NOW,
    });
    const second = await createTask({
      name: "second",
      project_id: "a",
      now: NOW,
    });
    assertEquals(
      (await transitionTask(first.id, { to: "coding", worker: WORKER })).ok,
      true,
    );

    const refused = await transitionTask(second.id, {
      to: "coding",
      worker: WORKER,
    });
    assertEquals(refused.ok, false);
    assertEquals((await readTask(second.id)).state, "queued");
    assertEquals((await readTask(second.id)).worker, null);

    await transitionTask(first.id, { to: "checks" });
    await transitionTask(first.id, { to: "review" });
    await transitionTask(first.id, { to: "done" });
    assertEquals(
      (await transitionTask(second.id, { to: "coding", worker: WORKER })).ok,
      true,
    );
  });
});

Deno.test("transitionTask() refuses a worker pane already used by another open task", async () => {
  await withState(async () => {
    const first = await createTask({
      name: "first",
      project_id: "a",
      now: NOW,
    });
    assertEquals(
      (await transitionTask(first.id, { to: "coding", worker: WORKER })).ok,
      true,
    );
    const second = await createTask({
      name: "second",
      project_id: "a",
      now: NOW,
    });
    const refused = await transitionTask(second.id, {
      to: "coding",
      worker: WORKER,
    });
    assertEquals(refused.ok, false);
    if (!refused.ok) assertMatch(refused.reason, new RegExp(first.id));
    assertEquals((await readTask(second.id)).worker, null);

    const otherSocket = await createTask({
      name: "other-socket",
      project_id: "a",
      now: NOW,
    });
    const other = { socket_path: "/s2", pane_id: WORKER.pane_id };
    assertEquals(
      (await transitionTask(otherSocket.id, { to: "coding", worker: other }))
        .ok,
      true,
    );

    for (const to of ["checks", "review", "done"] as const) {
      assertEquals((await transitionTask(first.id, { to })).ok, true);
    }
    assertEquals(
      (await transitionTask(second.id, { to: "coding", worker: WORKER })).ok,
      true,
    );
  });
});
