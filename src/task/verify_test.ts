import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import { createTask, taskDir } from "./task.ts";
import { outcomeForWorkerSignal, verifyCompletion } from "./verify.ts";

async function setup() {
  const data = await Deno.makeTempDir();
  const task = await createTask(data, { name: "coder", project_id: "a" });
  const impl = join(taskDir(data, task.id), "impl.md");
  return { data, task, impl };
}

Deno.test("verifyCompletion() needs impl.md containing the task's own marker", async () => {
  const { data, task, impl } = await setup();
  assertEquals(await verifyCompletion(data, task), {
    complete: false,
    reason: "missing impl.md",
  });

  await Deno.writeTextFile(impl, "work done, no marker\n");
  assertEquals((await verifyCompletion(data, task)).complete, false);

  await Deno.writeTextFile(impl, `DONE ${task.id} deadbeef\n`); // wrong marker
  assertEquals((await verifyCompletion(data, task)).complete, false);

  await Deno.writeTextFile(impl, `summary\n${task.marker}\n`);
  assertEquals(await verifyCompletion(data, task), { complete: true });
});

Deno.test("outcomeForWorkerSignal() never completes on a bare settle, a blocked or a dead worker", async () => {
  const { data, task, impl } = await setup();
  assertEquals(
    await outcomeForWorkerSignal(data, { task, signal: "settled" }),
    null,
  );

  await Deno.writeTextFile(impl, task.marker);
  assertEquals(
    await outcomeForWorkerSignal(data, { task, signal: "settled" }),
    "complete",
  );
  assertEquals(
    await outcomeForWorkerSignal(data, { task, signal: "blocked" }),
    "blocked",
  );
  assertEquals(
    await outcomeForWorkerSignal(data, { task, signal: "dead" }),
    "blocked",
  );
});
