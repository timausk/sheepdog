import { assertEquals, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import type { Worker } from "./worker.ts";
import { closeWorker, startWorker } from "./commands.ts";
import { hook } from "./hook.ts";
import { draft, FakeTools, PROJECT, report, withState } from "./testing.ts";
import { resumeWorkers } from "./wake.ts";
import { readWorker } from "./worker.ts";
import { stateDir } from "../project/config.ts";

async function start(tools: FakeTools): Promise<Worker> {
  const briefFile = await draft();
  return await startWorker({ project: PROJECT, role: "coder", briefFile }, tools.run);
}

/** Fires the hook for the first pane going to `status`, which is also its live status unless `live` differs. */
async function fire(tools: FakeTools, status: string, live = status): Promise<number> {
  const pane = tools.panes[0];
  if (pane) pane.agent_status = live;
  const data = { pane_id: pane?.pane_id ?? "w1:p1", agent_status: status };
  Deno.env.set("HERDR_PLUGIN_EVENT", "pane.agent_status_changed");
  Deno.env.set("HERDR_PLUGIN_EVENT_JSON", JSON.stringify({ data }));
  return await hook(tools.run);
}

async function restart(tools: FakeTools): Promise<number> {
  Deno.env.set("HERDR_PLUGIN_EVENT", "startup");
  return await hook(tools.run);
}

function wakes(tools: FakeTools): string[] {
  return tools.wakes.map((w) => w.id.split("_").slice(-2).join(" "));
}

async function lastLog(): Promise<string> {
  const log = await Deno.readTextFile(join(stateDir(), "hook.log"));
  return log.trim().split("\n").at(-1)!;
}

const HOOK_ENV = { HERDR_PLUGIN_EVENT: "", HERDR_PLUGIN_EVENT_JSON: "" };

Deno.test("hook() wakes the saved Lead chat for each outcome, with one id per outcome and round", () =>
  withState(async () => {
    const tools = new FakeTools();
    const worker = await start(tools);

    assertEquals(await fire(tools, "blocked"), 0);
    await fire(tools, "idle");
    await report(worker, "stuck\nverdict: blocked no key\n\n");
    await fire(tools, "idle");
    for (const verdict of ["done", "approve", "changes"]) {
      await report(worker, `work\nverdict: ${verdict}\n`);
      await fire(tools, "done");
    }
    await report(worker, "verdict: done\nmore work\n");
    await fire(tools, "done");
    assertEquals(wakes(tools), [
      "r1 popup",
      "r1 stopped",
      "r1 blocked",
      "r1 finished",
      "r1 finished",
      "r1 finished",
      "r1 stopped",
    ]);
    assertEquals(new Set(tools.wakes.map((w) => w.path)).size, 1);
    assertEquals(tools.wakes[0].path, "/api/session/ses_lead/synthetic");
  }, HOOK_ENV));

Deno.test("hook() ignores the idle agent before its first prompt", () =>
  withState(async () => {
    const tools = new FakeTools();
    let fired = 0;
    tools.onCall = async (call) => {
      if (!call.startsWith("herdr agent prompt")) return;
      tools.onCall = () => Promise.resolve();
      assertEquals(await fire(tools, "idle"), 0);
      fired++;
    };
    await start(tools);
    assertEquals([fired, tools.wakes], [1, []]);
  }, HOOK_ENV));

Deno.test("hook() ignores stale events, other panes and closed tabs and workers", () =>
  withState(async () => {
    const tools = new FakeTools();
    const worker = await start(tools);
    await fire(tools, "working");
    await fire(tools, "idle", "working");
    tools.panes[0].agent_session = { value: "ses_other" };
    await fire(tools, "done");

    await report(worker, "verdict: done\n");
    tools.panes = [];
    await fire(tools, "done");
    await closeWorker(worker.id, tools.run);
    await restart(tools);
    assertEquals(tools.wakes, []);
  }, HOOK_ENV));

Deno.test("hook() on startup wakes for this server's workers without a pane only", () =>
  withState(async () => {
    const tools = new FakeTools();
    await start(tools);
    tools.panes[0].agent_status = "idle";
    assertEquals(await restart(tools), 0);
    tools.panes = [];
    Deno.env.set("HERDR_SOCKET_PATH", "/s2");
    await restart(tools);
    assertEquals(tools.wakes, []);

    Deno.env.set("HERDR_SOCKET_PATH", "/s1");
    await restart(tools);
    assertEquals(wakes(tools), ["r1 gone"]);
  }, HOOK_ENV));

Deno.test("hook() logs a failed wake and an invalid event and exits non-zero", () =>
  withState(async () => {
    const tools = new FakeTools();
    await start(tools);
    tools.overrides["opencode api post"] = { stderr: "service unavailable" };
    assertEquals(await fire(tools, "idle"), 1);
    assertStringIncludes(await lastLog(), "service unavailable");

    Deno.env.set("HERDR_PLUGIN_EVENT_JSON", "{}");
    assertEquals(await hook(tools.run), 1);
    assertStringIncludes(await lastLog(), "missing data.pane_id");
  }, HOOK_ENV));

Deno.test("resumeWorkers() lists open workers, re-posts pending wakes and leaves old task folders alone", () =>
  withState(async () => {
    const old = join(stateDir(), "tasks", "T-20261222-0645-coder");
    await Deno.mkdir(old);
    await Deno.writeTextFile(join(old, "status.json"), '{"state":"coding"}');
    const tools = new FakeTools();
    const worker = await start(tools);

    const working = await resumeWorkers(PROJECT.id, tools.run);
    assertEquals([working.workers, working.wakes], [[worker], []]);
    assertEquals((await resumeWorkers("/other", tools.run)).workers, []);

    tools.panes = []; // a tab the user closed: only a verdict is still worth a wake
    assertEquals((await resumeWorkers(PROJECT.id, tools.run)).wakes, []);
    await report(worker, "verdict: done\n");
    await resumeWorkers(PROJECT.id, tools.run);
    assertEquals(wakes(tools), ["r1 finished"]);
    assertEquals(await Deno.readTextFile(join(old, "status.json")), '{"state":"coding"}');
  }, HOOK_ENV));

Deno.test("resumeWorkers() hands open workers to the given Lead chat before waking, else keeps the saved one", () =>
  withState(async () => {
    const tools = new FakeTools();
    const worker = await start(tools);
    await report(worker, "verdict: done\n");
    tools.panes[0].agent_status = "done";

    await resumeWorkers("/other", tools.run, { leadChat: "ses_new" });
    await resumeWorkers(PROJECT.id, tools.run, { leadChat: null });
    assertEquals(await readWorker(worker.id), worker);

    await resumeWorkers(PROJECT.id, tools.run, { leadChat: "ses_new" });
    assertEquals(await readWorker(worker.id), { ...worker, lead_session_id: "ses_new" });
    assertEquals(tools.wakes.map((w) => w.path), [
      "/api/session/ses_lead/synthetic",
      "/api/session/ses_new/synthetic",
    ]);
    assertEquals(new Set(tools.wakes.map((w) => w.id)).size, 2); // OpenCode refuses a reused id
  }));
