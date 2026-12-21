import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import type { Runner } from "../run.ts";
import { createTask, readTask, taskDir, transitionTask } from "../task/task.ts";
import type { Result } from "../run.ts";
import { resumeProject } from "./resume.ts";

const NOW = new Date("2026-12-20T10:00:00.000Z");
const PROJECT = {
  id: "/repo/shop",
  name: "acme/shop",
  checks: "just check",
  models: { lead: "a/b", coder: "a/c", reviewer: "a/r" },
  tracker: null,
};

Deno.test("resumeProject() lists a project's open tasks and wakes only those with a verdict", async () => {
  const dir = await Deno.makeTempDir();
  const home = Deno.env.get("HOME")!;
  Deno.env.set("HOME", dir);
  const wakes: string[] = [];
  const run: Runner = (cmd, args): Promise<Result> => {
    if (cmd === "herdr") {
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({
          result: {
            agent: { pane_id: "w1:p1", agent_session: { value: "ses_live" } },
          },
        }),
        stderr: "",
      });
    }
    if (cmd === "opencode" && args[1] === "post") {
      wakes.push(JSON.parse(args[args.indexOf("--data") + 1]).id);
      return Promise.resolve({ code: 0, stdout: "{}", stderr: "" });
    }
    return Promise.resolve({ code: 127, stdout: "", stderr: "unexpected" });
  };
  try {
    const done = await createTask({
      name: "done",
      project_id: PROJECT.id,
      now: NOW,
    });
    await transitionTask(done.id, {
      to: "coding",
      worker: { socket_path: "/s1", pane_id: "w1:p2" },
    });
    await Deno.writeTextFile(
      join(taskDir(done.id), "impl.md"),
      "work\nverdict: done\n",
    );
    const pending = await createTask({
      name: "pending",
      project_id: PROJECT.id,
      now: NOW,
    });
    await transitionTask(pending.id, { to: "coding" });
    const other = await createTask({
      name: "other",
      project_id: "/repo/other",
      now: NOW,
    });
    await Deno.writeTextFile(
      join(taskDir(other.id), "impl.md"),
      "verdict: done\n",
    );

    const resumed = await resumeProject(PROJECT, { pane: "w1:p1", run });
    assertEquals(resumed.tasks.map((t) => t.id), [done.id, pending.id]);
    assertEquals(resumed.wakes.map((w) => w.task.id), [done.id]);
    assertEquals(wakes, [`msg_${done.id.replaceAll("-", "_")}_r1_coding_complete`]);
    assertEquals((await readTask(pending.id)).state, "coding");
  } finally {
    Deno.env.set("HOME", home);
  }
});
