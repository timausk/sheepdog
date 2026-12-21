import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import { checksTask } from "./checks.ts";
import { createTask, readTask, taskDir, transitionTask } from "./task.ts";

const PROJECT: Project = {
  id: "/repo",
  name: "repo",
  checks: "just check",
  models: { lead: "a/b", coder: "a/b", reviewer: "a/b" },
  tracker: null,
};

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
