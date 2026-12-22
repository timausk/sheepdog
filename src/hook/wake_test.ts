import { assertEquals } from "@std/assert";
import type { Runner } from "../run.ts";
import { wakeTask } from "./wake.ts";

const TASK = {
  id: "T-20261220-1516-coder",
  project_id: "/repo/shop",
  state: "coding" as const,
  round: 2,
  worker: { socket_path: "/s1", pane_id: "w1:p2" },
  lead: { session_id: "ses_lead" },
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:05:00Z",
};

/** Fakes OpenCode's synthetic endpoint, which is the only call a wake makes. */
function fakeRunner({ wakeCode = 0 }: { wakeCode?: number } = {}) {
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
  const run: Runner = (cmd, args) => {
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

Deno.test("wakeTask() queues one synthetic message on the session it is given", async () => {
  const fake = fakeRunner();
  const result = await wakeTask(TASK, {
    session: "ses_lead",
    outcome: "complete",
    run: fake.run,
  });
  assertEquals(result, { ok: true, session_id: "ses_lead" });
  assertEquals(fake.posts.length, 1);
  assertEquals(fake.posts[0].path, "/api/session/ses_lead/synthetic");
  assertEquals(fake.posts[0].body.delivery, "queue");
  assertEquals(fake.posts[0].body.id, "msg_T_20261220_1516_coder_r2_coding_complete");
});

Deno.test("wakeTask() gives the Coder's and the Reviewer's wake of one round different ids", async () => {
  const ids: string[] = [];
  for (const state of ["coding", "review"] as const) {
    const fake = fakeRunner();
    await wakeTask({ ...TASK, state }, {
      session: "ses_lead",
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

Deno.test("wakeTask() reports a failed API without throwing", async () => {
  const failed = await wakeTask(TASK, {
    session: "ses_lead",
    outcome: "blocked",
    run: fakeRunner({ wakeCode: 1 }).run,
  });
  assertEquals(failed.ok, false);
  assertEquals(
    failed.ok === false && failed.reason.includes("service unavailable"),
    true,
  );
});
