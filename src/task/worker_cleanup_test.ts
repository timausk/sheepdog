import { assertEquals } from "@std/assert";
import type { Result, Runner } from "../run.ts";
import type { Task } from "./task.ts";
import { closeWorkerTabs, deleteWorkerSessions } from "./worker_cleanup.ts";

const TASK = { worker_sessions: ["ses_coder", "ses_reviewer"] } as Task;

/** Answers each call with the entry for its last argument, else with an empty success. */
function fakeRunner(answers: Record<string, Partial<Result>>): { calls: string[]; run: Runner } {
  const calls: string[] = [];
  const run: Runner = (cmd, args) => {
    calls.push([cmd, ...args].join(" "));
    return Promise.resolve({ code: 0, stdout: "{}", stderr: "", ...answers[args.at(-1)!] });
  };
  return { calls, run };
}

Deno.test("closeWorkerTabs() closes only the saved sessions' tabs and goes on after a failure", async () => {
  const panes = [
    { tab_id: "w1:t1", agent_session: { value: "ses_lead" } },
    { tab_id: "w1:t2", agent_session: { value: "ses_coder" } },
    { tab_id: "w1:t3" },
    { tab_id: "w1:t4", agent_session: { value: "ses_reviewer" } },
  ];
  const { calls, run } = fakeRunner({
    list: { stdout: JSON.stringify({ result: { panes } }) },
    "w1:t2": { code: 1, stdout: "", stderr: '{"error":{"code":"internal","message":"boom"}}' },
  });
  assertEquals(await closeWorkerTabs(TASK, run), [
    'Cannot close worker tab: Command "herdr tab close" failed: boom',
  ]);
  assertEquals(calls, ["herdr pane list", "herdr tab close w1:t2", "herdr tab close w1:t4"]);
});

Deno.test("deleteWorkerSessions() accepts a session already gone and names one it cannot delete", async () => {
  const { calls, run } = fakeRunner({
    "/api/session/ses_coder": {
      code: 1,
      stdout: '{"_tag":"SessionNotFoundError","sessionID":"ses_coder"}',
      stderr: "HTTP 404 Not Found",
    },
    "/api/session/ses_reviewer": { code: 1, stdout: "", stderr: "HTTP 500" },
  });
  assertEquals(await deleteWorkerSessions(TASK, run), [
    "Cannot delete OpenCode session ses_reviewer: HTTP 500",
  ]);
  assertEquals(calls, TASK.worker_sessions!.map((id) => `opencode api delete /api/session/${id}`));
});

Deno.test("worker cleanup touches nothing for a task without saved sessions", async () => {
  const { calls, run } = fakeRunner({});
  assertEquals(await closeWorkerTabs({} as Task, run), []);
  assertEquals(await deleteWorkerSessions({} as Task, run), []);
  assertEquals(calls, []);
});
