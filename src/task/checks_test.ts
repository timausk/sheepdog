import { assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import { checksPassed, checksTask } from "./checks.ts";
import { createTask, readTask, taskDir, transitionTask } from "./task.ts";

const PROJECT: Project = {
  id: "/repo",
  name: "repo",
  checks: "just check",
  models: { lead: "a/b", coder: "a/b", reviewer: "a/b" },
  tracker: null,
};

Deno.test("checksTask() saves the chat that ran it and keeps the saved one outside OpenCode", async () => {
  const home = Deno.env.get("HOME")!;
  const chat = Deno.env.get("OPENCODE_SESSION_ID");
  Deno.env.set("HOME", await Deno.makeTempDir());
  try {
    const { id } = await createTask({ name: "lead", project_id: PROJECT.id });
    await transitionTask(id, { to: "coding" });
    const fake = () => Promise.resolve({ code: 0, stdout: "", stderr: "" });

    Deno.env.set("OPENCODE_SESSION_ID", "ses_now");
    await checksTask(id, PROJECT, fake);
    assertEquals((await readTask(id)).lead, { session_id: "ses_now" });

    Deno.env.delete("OPENCODE_SESSION_ID");
    await transitionTask(id, { to: "review" });
    await transitionTask(id, { to: "coding" });
    await checksTask(id, PROJECT, fake);
    assertEquals((await readTask(id)).lead, { session_id: "ses_now" });
  } finally {
    Deno.env.set("HOME", home);
    if (chat === undefined) Deno.env.delete("OPENCODE_SESSION_ID");
    else Deno.env.set("OPENCODE_SESSION_ID", chat);
  }
});

Deno.test("checksTask() logs both streams and the exit code, and the task stays in checks", async () => {
  const home = Deno.env.get("HOME")!;
  Deno.env.set("HOME", await Deno.makeTempDir());
  try {
    const { id } = await createTask({ name: "checks", project_id: PROJECT.id });
    await transitionTask(id, { to: "coding" });
    let seen: string[] = [];
    const fake =
      (result: { code: number; stdout: string; stderr: string }) =>
      (cmd: string, args: string[], opts?: { cwd?: string }) => {
        seen = [cmd, ...args, String(opts?.cwd)];
        return Promise.resolve(result);
      };
    const log = join(taskDir(id), "checks.log");

    const passed = await checksTask(id, PROJECT, fake({ code: 0, stdout: "ok\n", stderr: "warn" }));
    assertEquals([passed.passed, seen], [true, ["sh", "-c", "just check", "/repo"]]);
    assertEquals(await Deno.readTextFile(log), "ok\nwarn\nexit: 0\n");
    assertEquals((await readTask(id)).state, "checks");

    await transitionTask(id, { to: "coding" });
    const failed = await checksTask(id, PROJECT, fake({ code: 3, stdout: "", stderr: "boom\n" }));
    assertEquals([failed.passed, failed.code], [false, 3]);
    assertEquals(await Deno.readTextFile(log), "boom\nexit: 3\n");
  } finally {
    Deno.env.set("HOME", home);
  }
});

Deno.test("checksTask() leaves no green log behind when a later run is interrupted", async () => {
  const home = Deno.env.get("HOME")!;
  Deno.env.set("HOME", await Deno.makeTempDir());
  try {
    const { id } = await createTask({ name: "stale", project_id: PROJECT.id });
    await transitionTask(id, { to: "coding" });
    await Deno.writeTextFile(join(taskDir(id), "checks.log"), "ok\nexit: 0\n");

    const interrupted = () => Promise.reject(new Error("interrupted"));
    await assertRejects(() => checksTask(id, PROJECT, interrupted), Error, "interrupted");
    assertEquals(await checksPassed(await readTask(id)), false);
  } finally {
    Deno.env.set("HOME", home);
  }
});
