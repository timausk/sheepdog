import { assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import { stateDir } from "../project/config.ts";
import type { TaskState } from "./task.ts";
import { createTask, readTask, taskDir, transitionTask } from "./task.ts";
import { cleanTask } from "./clean.ts";

const NOW = new Date(2026, 11, 21, 10, 51);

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

/** A task at `state`, with every artefact `task clean` knows about written. */
async function writeTask(
  name: string,
  state: TaskState,
  brief = `brief of ${name}`,
): Promise<string> {
  const { id } = await createTask({ name, project_id: "a", now: NOW });
  const route: Record<TaskState, TaskState[]> = {
    queued: [],
    coding: ["coding"],
    checks: ["coding", "checks"],
    review: ["coding", "checks", "review"],
    done: ["coding", "checks", "review", "done"],
    blocked: ["blocked"],
  };
  for (const to of route[state]) await transitionTask(id, { to });
  const dir = taskDir(id);
  const files = [
    "brief.md",
    "impl.md",
    "impl-1.md",
    "fix-2.md",
    "checks.log",
    "diff.patch",
    "summary.md",
    "review-1.md",
    "review-2.md",
  ];
  await Deno.writeTextFile(join(dir, "brief.md"), brief);
  for (const f of files.filter((f) => f !== "brief.md")) {
    await Deno.writeTextFile(join(dir, f), f);
  }
  return id;
}

async function names(id: string): Promise<string[]> {
  const found: string[] = [];
  for await (const entry of Deno.readDir(taskDir(id))) found.push(entry.name);
  return found.sort();
}

Deno.test("cleanTask() refuses a task that is not done", async () => {
  await withState(async () => {
    const id = await writeTask("open", "review");
    await assertRejects(() => cleanTask(id), Error, "not done");
    assertEquals((await names(id)).includes("impl.md"), true);
  });
});

Deno.test("cleanTask() refuses a done task without summary.md", async () => {
  await withState(async () => {
    const id = await writeTask("no-summary", "done");
    await Deno.remove(join(taskDir(id), "summary.md"));
    await assertRejects(() => cleanTask(id), Error, "no summary.md");
    assertEquals((await names(id)).includes("impl.md"), true);
  });
});

Deno.test("cleanTask() keeps status, brief, summary and reviews and removes the rest", async () => {
  await withState(async () => {
    const id = await writeTask("clean", "done");
    const draft = join(stateDir(), "tasks", "draft-20261221-1051.md");
    await Deno.writeTextFile(draft, `brief of clean`);
    const other = join(stateDir(), "tasks", "draft-other.md");
    await Deno.writeTextFile(other, "another brief");

    await cleanTask(id);
    assertEquals(await names(id), [
      "brief.md",
      "review-1.md",
      "review-2.md",
      "status.json",
      "summary.md",
    ]);
    assertEquals(await Deno.stat(draft).catch(() => null), null);
    assertEquals((await Deno.stat(other)).isFile, true);
    assertEquals((await readTask(id)).state, "done");

    assertEquals(await cleanTask(id), []);
  });
});

Deno.test("cleanTask() with closed removes the whole task directory and its draft", async () => {
  await withState(async () => {
    const id = await writeTask("closed", "done");
    const draft = join(stateDir(), "tasks", "draft-20261221-1051.md");
    await Deno.writeTextFile(draft, `brief of closed`);
    const other = join(stateDir(), "tasks", "draft-other.md");
    await Deno.writeTextFile(other, "another brief");

    await cleanTask(id, { closed: true });
    assertEquals(await Deno.stat(taskDir(id)).catch(() => null), null);
    assertEquals(await Deno.stat(draft).catch(() => null), null);
    assertEquals((await Deno.stat(other)).isFile, true);
    await assertRejects(() => cleanTask(id, { closed: true }), Deno.errors.NotFound);
  });
});
