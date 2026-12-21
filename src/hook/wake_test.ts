import { assertEquals } from "@std/assert";
import type { Runner } from "../run.ts";
import { wakeTask } from "./wake.ts";

const TASK = {
  id: "T-20261220-1516-coder",
  project_id: "/repo/shop",
  state: "coding" as const,
  round: 2,
  worker: { socket_path: "/s1", pane_id: "w1:p2" },
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:05:00Z",
};

/** Fakes Herdr's agent lookup and OpenCode's session list and synthetic endpoint. */
function fakeRunner(
  { live, sessions = [], wakeCode = 0 }: {
    live?: string;
    sessions?: Array<Record<string, unknown>>;
    wakeCode?: number;
  } = {},
) {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
  const run: Runner = (cmd, args) => {
    if (cmd === "herdr" && args[0] === "agent" && args[1] === "get") {
      const result = live
        ? { agent: { pane_id: live, agent_session: { value: live } } }
        : { error: { code: "agent_not_found", message: "no agent" } };
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ result }),
        stderr: "",
      });
    }
    if (cmd === "opencode" && args[0] === "api" && args[1] === "get") {
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify({ data: sessions }),
        stderr: "",
      });
    }
    if (cmd === "opencode" && args[0] === "api" && args[1] === "post") {
      posts.push({
        path: args[2],
        body: JSON.parse(args[args.indexOf("--data") + 1]),
      });
      return Promise.resolve({
        code: wakeCode,
        stdout: "{}",
        stderr: wakeCode ? "service unavailable" : "",
      });
    }
    return Promise.resolve({ code: 127, stdout: "", stderr: "unexpected" });
  };
  return { run, posts };
}

Deno.test("wakeTask() queues one synthetic message on the live Lead session", async () => {
  const fake = fakeRunner({ live: "ses_live" });
  const result = await wakeTask(TASK, {
    pane: "w1:p1",
    outcome: "complete",
    run: fake.run,
  });
  assertEquals(result, { ok: true, session_id: "ses_live" });
  assertEquals(fake.posts.length, 1);
  assertEquals(fake.posts[0].path, "/api/session/ses_live/synthetic");
  assertEquals(fake.posts[0].body.delivery, "queue");
  assertEquals(fake.posts[0].body.id, "msg_T_20261220_1516_coder_r2_coding_complete");
});

Deno.test("wakeTask() gives the Coder's and the Reviewer's wake of one round different ids", async () => {
  const ids: string[] = [];
  for (const state of ["coding", "review"] as const) {
    const fake = fakeRunner({ live: "ses_live" });
    await wakeTask({ ...TASK, state }, {
      pane: "w1:p1",
      outcome: "complete",
      run: fake.run,
    });
    ids.push(fake.posts[0].body.id as string);
  }
  assertEquals(ids, [
    "msg_T_20261220_1516_coder_r2_coding_complete",
    "msg_T_20261220_1516_coder_r2_review_complete",
  ]);
});

Deno.test("wakeTask() falls back to the newest top-level lead session of the project", async () => {
  const fake = fakeRunner({
    sessions: [
      { id: "ses_child", agent: "sheepdog/lead", parentID: "ses_lead" },
      { id: "ses_coder", agent: "sheepdog/coder" },
      { id: "ses_lead", agent: "sheepdog/lead" },
    ],
  });
  const result = await wakeTask(TASK, {
    pane: "w1:p1",
    outcome: "blocked",
    run: fake.run,
  });
  assertEquals(result, { ok: true, session_id: "ses_lead" });
  assertEquals(fake.posts[0].path, "/api/session/ses_lead/synthetic");
});

Deno.test("wakeTask() reports a missing Lead session and a failed API without throwing", async () => {
  const noLead = await wakeTask(TASK, {
    pane: "w1:p1",
    outcome: "complete",
    run: fakeRunner({ sessions: [] }).run,
  });
  assertEquals(noLead, { ok: false, reason: "no Lead session" });

  const failing = fakeRunner({ live: "ses_live", wakeCode: 1 });
  const failed = await wakeTask(TASK, {
    pane: "w1:p1",
    outcome: "complete",
    run: failing.run,
  });
  assertEquals(failed.ok, false);
  assertEquals(
    failed.ok === false && failed.reason.includes("service unavailable"),
    true,
  );
});
