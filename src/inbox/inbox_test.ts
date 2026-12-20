import { assertEquals } from "@std/assert";
import type { NewEvent } from "./inbox.ts";
import { appendEventOnce, eventId, listPending, markHandled } from "./inbox.ts";
import { createTask, readTask, transitionTask } from "../task/task.ts";

const EVENT: NewEvent = {
  task_id: "T-20261219-1455-coder",
  seq: 1,
  kind: "complete",
  socket_path: "/s1",
  pane_id: "w1:p2",
  agent_status: "done",
};

Deno.test("eventId() is msg_ + task id + transition, safe as file name and wake id", () => {
  assertEquals(eventId(EVENT), "msg_T_20261219_1455_coder_1_complete");
});

Deno.test("appendEventOnce() twice with the same key stores exactly one entry, also after handling", async () => {
  const data = await Deno.makeTempDir();
  const first = await appendEventOnce(data, EVENT, { now: new Date(1) });
  const again = await appendEventOnce(
    data,
    { ...EVENT, agent_status: "idle" },
    {
      now: new Date(2),
    },
  );
  assertEquals(again, first);
  assertEquals(await listPending(data), [first]);

  await markHandled(data, first.id);
  await appendEventOnce(data, EVENT);
  assertEquals(await listPending(data), []);
});

Deno.test("appendEventOnce() keeps every event when many arrive at once, duplicates included", async () => {
  const data = await Deno.makeTempDir();
  const events = Array.from({ length: 20 }, (_, i) => ({ ...EVENT, seq: i }));
  await Promise.all(
    [...events, ...events].map((e) => appendEventOnce(data, e)),
  );
  assertEquals(
    (await listPending(data)).map((e) => e.seq).sort((a, b) => a - b),
    events.map((e) => e.seq),
  );
});

Deno.test("events applied out of order cannot corrupt task state", async () => {
  const data = await Deno.makeTempDir();
  const { id } = await createTask(data, { name: "coder", project_id: "a" });
  await transitionTask(data, { id, to: "coding" }); // seq 1
  const done = await appendEventOnce(data, { ...EVENT, task_id: id, seq: 1 });
  await transitionTask(data, { id, to: "checks", seq: done.seq }); // seq 2
  const blocked = await appendEventOnce(data, {
    ...EVENT,
    task_id: id,
    seq: 1,
    kind: "blocked",
  }); // late

  assertEquals(
    (await transitionTask(data, { id, to: "blocked", seq: blocked.seq })).ok,
    false,
  );
  assertEquals(
    (await transitionTask(data, { id, to: "checks", seq: done.seq })).ok,
    false,
  ); // replay
  assertEquals((await readTask(data, id)).state, "checks");
});
