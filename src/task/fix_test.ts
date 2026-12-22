import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import type { Runner } from "../run.ts";
import { createTask, readTask, taskDir, transitionTask } from "./task.ts";
import { fixTask } from "./fix.ts";

const PROJECT = {
  id: "/repo/shop",
  name: "acme/shop",
  checks: "just check",
  models: { lead: "a/b", coder: "a/c", reviewer: "a/r" },
  tracker: null,
};

/** A project workspace whose Coder agent is idle and prompts without waiting. */
const fakeRunner: Runner = (cmd, args) => {
  const ok = (value: unknown) =>
    Promise.resolve({ code: 0, stdout: JSON.stringify({ result: value }), stderr: "" });
  if (cmd === "herdr" && args[0] === "workspace") {
    return ok({ workspaces: [{ workspace_id: "w1", label: PROJECT.name }] });
  }
  if (cmd === "herdr" && args[0] === "agent" && args[1] === "get") {
    return ok({ agent: { pane_id: "w1:p2", agent_status: "idle" } });
  }
  if (cmd === "herdr" && args[0] === "agent" && args[1] === "prompt") return ok({});
  return Promise.resolve({ code: 127, stdout: "", stderr: `unexpected ${cmd} ${args[0]}` });
};

Deno.test("fixTask() saves the chat that ran it and keeps the saved one outside OpenCode", async () => {
  const home = Deno.env.get("HOME")!;
  const chat = Deno.env.get("OPENCODE_SESSION_ID");
  const socket = Deno.env.get("HERDR_SOCKET_PATH");
  Deno.env.set("HOME", await Deno.makeTempDir());
  try {
    Deno.env.set("HERDR_SOCKET_PATH", "/s1");
    const config = await Deno.makeTempDir();
    Deno.env.set("SHEEPDOG_CONFIG", join(config, "config.jsonc"));
    await Deno.mkdir(join(config, "projects"));
    await Deno.writeTextFile(join(config, "config.jsonc"), '{"project_roots": ["/repo"]}');
    await Deno.writeTextFile(
      join(config, "projects", "acme_shop.jsonc"),
      JSON.stringify(PROJECT),
    );
    const task = await createTask({ name: "coder", project_id: PROJECT.id });
    await transitionTask(task.id, { to: "coding", lead: { session_id: "ses_saved" } });
    await transitionTask(task.id, { to: "blocked" });
    await Deno.writeTextFile(join(taskDir(task.id), "impl.md"), "verdict: blocked stuck\n");

    Deno.env.delete("OPENCODE_SESSION_ID");
    await fixTask(task.id, "# fix\n", fakeRunner);
    assertEquals((await readTask(task.id)).lead, { session_id: "ses_saved" });

    await transitionTask(task.id, { to: "blocked" });
    Deno.env.set("OPENCODE_SESSION_ID", "ses_now");
    await fixTask(task.id, "# fix\n", fakeRunner);
    assertEquals((await readTask(task.id)).lead, { session_id: "ses_now" });
  } finally {
    Deno.env.set("HOME", home);
    Deno.env.delete("SHEEPDOG_CONFIG");
    if (chat === undefined) Deno.env.delete("OPENCODE_SESSION_ID");
    else Deno.env.set("OPENCODE_SESSION_ID", chat);
    if (socket === undefined) Deno.env.delete("HERDR_SOCKET_PATH");
    else Deno.env.set("HERDR_SOCKET_PATH", socket);
  }
});
