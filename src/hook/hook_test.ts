import { assertEquals } from "@std/assert";
import { join } from "@std/path";
import type { Result, Runner } from "../run.ts";
import { stateDir } from "../project/config.ts";
import { createTask, taskDir, transitionTask } from "../task/task.ts";
import { hook } from "./hook.ts";

const NOW = new Date("2026-12-20T10:00:00.000Z");
const SOCKET = "/s1";
const PROJECT = {
  id: "/repo/shop",
  name: "acme/shop",
  checks: "just check",
  models: { lead: "a/b", coder: "a/c", reviewer: "a/r" },
  tracker: null,
};

/** Herdr's live panes plus the OpenCode synthetic endpoint; the Lead itself comes from the task. */
function fakeRunner(
  { wakes, livePanes = [], wakeFails = false }: {
    wakes: Array<Record<string, unknown>>;
    livePanes?: string[];
    wakeFails?: boolean;
  },
) {
  const run: Runner = (rawCmd, args): Promise<Result> => {
    const cmd = rawCmd === "/fake/herdr" ? "herdr" : rawCmd; // HERDR_BIN_PATH is set
    const result = (value: unknown) =>
      Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ result: value }),
        stderr: "",
      });
    if (cmd === "herdr" && args[0] === "agent" && args[1] === "list") {
      return result({ agents: livePanes.map((pane_id) => ({ pane_id })) });
    }
    if (cmd === "opencode" && args[1] === "post") {
      if (wakeFails) {
        return Promise.resolve({
          code: 1,
          stdout: "",
          stderr: "service unavailable",
        });
      }
      wakes.push({
        path: args[2],
        ...JSON.parse(args[args.indexOf("--data") + 1]),
      });
      return Promise.resolve({ code: 0, stdout: "{}", stderr: "" });
    }
    return Promise.resolve({ code: 127, stdout: "", stderr: "unexpected" });
  };
  return run;
}

function env(values: Record<string, string>) {
  return { get: (name: string) => values[name] };
}

function statusEnv(pane: string, status: string) {
  return env({
    HERDR_PLUGIN_EVENT: "pane.agent_status_changed",
    HERDR_PLUGIN_EVENT_JSON: JSON.stringify({
      data: { pane_id: pane, agent_status: status },
    }),
    HERDR_SOCKET_PATH: SOCKET,
    HERDR_BIN_PATH: "/fake/herdr",
  });
}

function hookLog(): string {
  return join(stateDir(), "hook.log");
}

async function withSetup(run: () => Promise<void>): Promise<void> {
  const config = await Deno.makeTempDir();
  Deno.env.set("SHEEPDOG_CONFIG", join(config, "config.jsonc"));
  const home = Deno.env.get("HOME")!;
  Deno.env.set("HOME", await Deno.makeTempDir());
  await Deno.mkdir(join(config, "projects"));
  await Deno.writeTextFile(
    join(config, "config.jsonc"),
    '{"project_roots": ["/repo"]}',
  );
  await Deno.writeTextFile(
    join(config, "projects", "acme_shop.jsonc"),
    JSON.stringify(PROJECT),
  );
  try {
    await run();
  } finally {
    Deno.env.delete("SHEEPDOG_CONFIG");
    Deno.env.set("HOME", home);
  }
}

Deno.test("hook() wakes the Lead when a worker settles with a verdict and never changes the task", async () => {
  await withSetup(async () => {
    const task = await createTask({
      name: "coder",
      project_id: PROJECT.id,
      now: NOW,
    });
    await transitionTask(task.id, {
      to: "coding",
      worker: { socket_path: SOCKET, pane_id: "w1:p2" },
      lead: { session_id: "ses_chat" },
    });
    await Deno.writeTextFile(
      join(taskDir(task.id), "impl.md"),
      "done\nverdict: done\n",
    );
    const wakes: Array<Record<string, unknown>> = [];

    assertEquals(
      await hook({
        env: statusEnv("w1:p2", "done"),
        run: fakeRunner({ wakes }),
      }),
      0,
    );
    assertEquals(wakes.map((w) => w.id), [
      `msg_${task.id.replaceAll("-", "_")}_r1_coding_complete`,
    ]);
    assertEquals(wakes[0].path, "/api/session/ses_chat/synthetic");
    assertEquals(wakes[0].delivery, "queue");

    const log = await Deno.readTextFile(hookLog());
    const last = JSON.parse(log.trim().split("\n").pop()!);
    assertEquals([last.task_id, last.outcome], [task.id, "complete"]);
    const stored = JSON.parse(
      await Deno.readTextFile(join(taskDir(task.id), "status.json")),
    );
    assertEquals(stored.state, "coding");
  });
});

Deno.test("hook() wakes the Lead once a Reviewer's review-<round>.md ends with a verdict", async () => {
  await withSetup(async () => {
    const task = await createTask({ name: "coder", project_id: PROJECT.id, now: NOW });
    for (const to of ["coding", "checks"] as const) await transitionTask(task.id, { to });
    await transitionTask(task.id, {
      to: "review",
      worker: { socket_path: SOCKET, pane_id: "w1:p3" },
      lead: { session_id: "ses_chat" },
    });
    const wakes: Array<Record<string, unknown>> = [];
    const run = fakeRunner({ wakes });
    const file = join(taskDir(task.id), "review-1.md");

    await Deno.writeTextFile(file, "still writing\n");
    assertEquals(await hook({ env: statusEnv("w1:p3", "done"), run }), 0);
    assertEquals(wakes, []);

    await Deno.writeTextFile(file, "one finding\nverdict: changes\n");
    assertEquals(await hook({ env: statusEnv("w1:p3", "done"), run }), 0);
    assertEquals(wakes.map((w) => w.id), [
      `msg_${task.id.replaceAll("-", "_")}_r1_review_complete`,
    ]);
  });
});

Deno.test("hook() ignores other statuses, unknown panes and tasks without a verdict, and logs none of them", async () => {
  await withSetup(async () => {
    const task = await createTask({
      name: "coder",
      project_id: PROJECT.id,
      now: NOW,
    });
    await transitionTask(task.id, {
      to: "coding",
      worker: { socket_path: SOCKET, pane_id: "w1:p2" },
    });
    const wakes: Array<Record<string, unknown>> = [];
    const run = fakeRunner({ wakes });
    const ignored = [
      ["w1:p2", "working"],
      ["w1:p2", "unknown"],
      ["w1:p9", "done"],
      ["w1:p2", "idle"],
    ];
    for (const [pane, status] of ignored) {
      assertEquals(await hook({ env: statusEnv(pane, status), run }), 0);
    }
    const other = env({
      HERDR_PLUGIN_EVENT: "other",
      HERDR_SOCKET_PATH: SOCKET,
    });
    assertEquals(await hook({ env: other, run }), 0);
    assertEquals(wakes, []);
    assertEquals(
      await Deno.stat(hookLog()).then(() => true, () => false),
      false,
    );
  });
});

Deno.test("hook() wakes a Lead on startup only for tasks whose worker pane has vanished", async () => {
  await withSetup(async () => {
    const gone = await createTask({
      name: "gone",
      project_id: PROJECT.id,
      now: NOW,
    });
    const alive = await createTask({
      name: "alive",
      project_id: PROJECT.id,
      now: NOW,
    });
    const elsewhere = await createTask({
      name: "elsewhere",
      project_id: PROJECT.id,
      now: NOW,
    });
    await transitionTask(gone.id, {
      to: "coding",
      worker: { socket_path: SOCKET, pane_id: "w1:p2" },
      lead: { session_id: "ses_chat" },
    });
    await transitionTask(alive.id, {
      to: "coding",
      worker: { socket_path: SOCKET, pane_id: "w1:p3" },
    });
    await transitionTask(elsewhere.id, {
      to: "coding",
      worker: { socket_path: "/s2", pane_id: "w1:p4" },
    });
    const wakes: Array<Record<string, unknown>> = [];

    const code = await hook({
      env: env({
        HERDR_PLUGIN_EVENT: "startup",
        HERDR_SOCKET_PATH: SOCKET,
        HERDR_BIN_PATH: "/fake/herdr",
      }),
      run: fakeRunner({ wakes, livePanes: ["w9:p1", "w1:p3"] }),
    });
    assertEquals(code, 0);
    assertEquals(wakes.map((w) => w.id), [
      `msg_${gone.id.replaceAll("-", "_")}_r1_coding_blocked`,
    ]);
    assertEquals(
      await Deno.stat(hookLog()).then(() => true, () => false),
      false,
    );
  });
});

Deno.test("hook() logs a failed wake as an error and exits non-zero", async () => {
  await withSetup(async () => {
    const task = await createTask({
      name: "coder",
      project_id: PROJECT.id,
      now: NOW,
    });
    await transitionTask(task.id, {
      to: "coding",
      worker: { socket_path: SOCKET, pane_id: "w1:p2" },
      lead: { session_id: "ses_chat" },
    });
    await Deno.writeTextFile(
      join(taskDir(task.id), "impl.md"),
      "verdict: blocked need the API key\n",
    );

    const code = await hook({
      env: statusEnv("w1:p2", "blocked"),
      run: fakeRunner({ wakes: [], wakeFails: true }),
    });
    assertEquals(code, 1);
    const last = JSON.parse(
      (await Deno.readTextFile(hookLog())).trim().split("\n").pop()!,
    );
    assertEquals([last.task_id, last.outcome, last.error], [
      task.id,
      "blocked",
      "opencode api failed: service unavailable",
    ]);
  });
});

Deno.test("hook() logs a failed wake with its reason for a task without a saved Lead session, also on startup", async () => {
  await withSetup(async () => {
    const task = await createTask({
      name: "coder",
      project_id: PROJECT.id,
      now: NOW,
    });
    await transitionTask(task.id, {
      to: "coding",
      worker: { socket_path: SOCKET, pane_id: "w1:p2" },
    });
    await Deno.writeTextFile(
      join(taskDir(task.id), "impl.md"),
      "verdict: done\n",
    );
    const wakes: Array<Record<string, unknown>> = [];
    const run = fakeRunner({ wakes, livePanes: ["w9:p1"] });

    assertEquals(await hook({ env: statusEnv("w1:p2", "done"), run }), 1);
    const status = JSON.parse(
      (await Deno.readTextFile(hookLog())).trim().split("\n").pop()!,
    );
    assertEquals([status.task_id, status.wake.ok], [task.id, false]);
    assertEquals(String(status.error).includes("no Lead session saved"), true);

    assertEquals(
      await hook({
        env: env({
          HERDR_PLUGIN_EVENT: "startup",
          HERDR_SOCKET_PATH: SOCKET,
          HERDR_BIN_PATH: "/fake/herdr",
        }),
        run,
      }),
      1,
    );
    const startup = JSON.parse(
      (await Deno.readTextFile(hookLog())).trim().split("\n").pop()!,
    );
    assertEquals(startup.event, "startup");
    assertEquals(String(startup.error).includes("no Lead session saved"), true);
    assertEquals(wakes, []);
  });
});

Deno.test("hook() logs an invalid event and exits non-zero", async () => {
  await withSetup(async () => {
    const code = await hook({
      env: env({
        HERDR_PLUGIN_EVENT: "pane.agent_status_changed",
        HERDR_PLUGIN_EVENT_JSON: "{}",
        HERDR_SOCKET_PATH: SOCKET,
      }),
      run: fakeRunner({ wakes: [] }),
    });
    assertEquals(code, 1);
    const log = await Deno.readTextFile(hookLog());
    assertEquals(log.includes("missing data.pane_id"), true);
  });
});
