import { assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import type { Result, Runner } from "../run.ts";
import { listTasks, readTask, taskDir, transitionTask } from "../task/task.ts";
import { startReview } from "../task/review.ts";
import { startTask } from "./start.ts";

const PROJECT: Project = {
  id: "/repo",
  name: "acme/shop",
  checks: "just check",
  models: { lead: "p/lead", coder: "p/coder", reviewer: "p/reviewer" },
  tracker: null,
};

/** A Runner answering `git`, `herdr` and `opencode` as a workspace `w1` with an idle pane would. */
function fakeRunner(branch: string): Runner {
  return (cmd, args) => {
    const ok = (stdout: string): Promise<Result> =>
      Promise.resolve({ code: 0, stdout, stderr: "" });
    if (cmd === "git") {
      const ref = args[args.length - 1];
      if (ref === "--porcelain") return ok("");
      if (ref === "HEAD") return ok(branch);
      if (ref.startsWith("refs/remotes/origin/HEAD")) return ok("origin/trunk");
    }
    if (cmd === "herdr") {
      if (args[0] === "workspace" && args[1] === "list") {
        return ok(
          JSON.stringify({ result: { workspaces: [{ workspace_id: "w1", label: "acme/shop" }] } }),
        );
      }
      if (args[0] === "tab" && args[1] === "create") {
        return ok(JSON.stringify({ result: { root_pane: { pane_id: "w1:p2" } } }));
      }
      if (args[0] === "agent" && args[1] === "start") {
        return ok(JSON.stringify({ result: { agent: { name: args[2] } } }));
      }
      if (args[0] === "agent" && args[1] === "prompt") return ok(JSON.stringify({ result: {} }));
    }
    if (cmd === "opencode") {
      return ok(JSON.stringify({ data: { id: "ses_test" } }));
    }
    return Promise.resolve({ code: 127, stdout: "", stderr: `Cannot find command "${cmd}"` });
  };
}

/** A `git status --porcelain` answering `stdout` with `code`, and the rest as `fakeRunner` would. */
function statusRunner(stdout: string, code = 0): Runner {
  const base = fakeRunner("feat/x");
  return (cmd, args, opts) =>
    cmd === "git" && args[args.length - 1] === "--porcelain"
      ? Promise.resolve({ code, stdout, stderr: code === 0 ? "" : "fatal: not a repository" })
      : base(cmd, args, opts);
}

/** Temp `HOME` with a `draft-fix-2.md` brief; restores every variable it changes, including ones that were unset. */
async function withDraft(run: (draft: string) => Promise<void>): Promise<void> {
  const before = new Map<string, string | undefined>();
  const set = (key: string, value: string) => {
    if (!before.has(key)) before.set(key, Deno.env.get(key));
    Deno.env.set(key, value);
  };
  const dir = await Deno.makeTempDir();
  set("HOME", dir);
  set("HERDR_SOCKET_PATH", join(dir, "herdr.sock"));
  try {
    const draft = join(dir, ".local", "state", "sheepdog", "tasks", "draft-fix-2.md");
    await Deno.mkdir(join(dir, ".local", "state", "sheepdog", "tasks"), { recursive: true });
    await Deno.writeTextFile(draft, "# brief\n");
    await run(draft);
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  }
}

/** The refusal contract: the draft stays in place and no task is created. */
async function assertRefused(draft: string, runner: Runner, reason: string): Promise<void> {
  await assertRejects(() => startTask(PROJECT, draft, runner), Error, reason);
  assertEquals(await Deno.readTextFile(draft), "# brief\n");
  assertEquals(await listTasks(), []);
}

Deno.test("startTask() moves the brief into the task directory", async () => {
  await withDraft(async (draft) => {
    const task = await startTask(PROJECT, draft, fakeRunner("feat/x"));

    assertEquals(await Deno.readTextFile(join(taskDir(task.id), "brief.md")), "# brief\n");
    assertEquals(await Deno.stat(draft).catch(() => null), null);
    assertEquals(task.state, "coding");
  });
});

Deno.test("startTask() saves the chat that ran it", async () => {
  await withDraft(async (draft) => {
    const before = Deno.env.get("OPENCODE_SESSION_ID");
    try {
      Deno.env.set("OPENCODE_SESSION_ID", "ses_lead_chat");
      const task = await startTask(PROJECT, draft, fakeRunner("feat/x"));
      assertEquals((await readTask(task.id)).lead, { session_id: "ses_lead_chat" });
    } finally {
      if (before === undefined) Deno.env.delete("OPENCODE_SESSION_ID");
      else Deno.env.set("OPENCODE_SESSION_ID", before);
    }
  });
});

Deno.test("startTask() outside OpenCode creates the task without a chat", async () => {
  await withDraft(async (draft) => {
    const before = Deno.env.get("OPENCODE_SESSION_ID");
    try {
      Deno.env.delete("OPENCODE_SESSION_ID");
      const task = await startTask(PROJECT, draft, fakeRunner("feat/x"));
      assertEquals((await readTask(task.id)).lead, undefined);
    } finally {
      if (before === undefined) Deno.env.delete("OPENCODE_SESSION_ID");
      else Deno.env.set("OPENCODE_SESSION_ID", before);
    }
  });
});

Deno.test("startReview() saves the chat that ran it, also after checks left none", async () => {
  await withDraft(async (draft) => {
    const before = Deno.env.get("OPENCODE_SESSION_ID");
    try {
      Deno.env.delete("OPENCODE_SESSION_ID");
      const task = await startTask(PROJECT, draft, fakeRunner("feat/x"));
      await transitionTask(task.id, { to: "checks" });
      await Deno.writeTextFile(join(taskDir(task.id), "checks.log"), "ok\nexit: 0\n");

      Deno.env.set("OPENCODE_SESSION_ID", "ses_lead_chat");
      const moved = await startReview(task.id, PROJECT, fakeRunner("feat/x"));
      assertEquals(moved.state, "review");
      assertEquals(moved.worker_sessions, ["ses_test", "ses_test"]); // Coder and Reviewer
      assertEquals((await readTask(task.id)).lead, { session_id: "ses_lead_chat" });
    } finally {
      if (before === undefined) Deno.env.delete("OPENCODE_SESSION_ID");
      else Deno.env.set("OPENCODE_SESSION_ID", before);
    }
  });
});

Deno.test("startTask() refused on a protected branch leaves the draft and creates no task", async () => {
  await withDraft((draft) => assertRefused(draft, fakeRunner("trunk"), "protected"));
});

Deno.test("startTask() refused on uncommitted changes leaves the draft and creates no task", async () => {
  await withDraft((draft) =>
    assertRefused(draft, statusRunner(" M src/cli.ts\n?? notes.md\n"), "uncommitted changes")
  );
});

Deno.test("startTask() refused when git status fails leaves the draft and creates no task", async () => {
  await withDraft((draft) => assertRefused(draft, statusRunner("", 128), "git status failed"));
});
