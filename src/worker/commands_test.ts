import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { join } from "@std/path";
import type { WorkerRole } from "./worker.ts";
import { closeWorker, sendFollowUp, startWorker } from "./commands.ts";
import { hook } from "./hook.ts";
import { draft, FakeTools, PROJECT, report, withState } from "./testing.ts";
import { resumeWorkers } from "./wake.ts";
import { openWorkers, readWorker, workerDir } from "./worker.ts";
import { stateDir } from "../project/config.ts";

async function start(tools: FakeTools, role: WorkerRole = "coder") {
  return await startWorker({ project: PROJECT, role, briefFile: await draft() }, tools.run);
}

/** Lets the worker finish its round with `text` as its report. */
async function settle(tools: FakeTools, id: string, text: string) {
  await report(await readWorker(id), text);
  tools.panes[0].agent_status = "done";
}

async function send(tools: FakeTools, id: string, ok = false) {
  return await sendFollowUp({ id, file: await draft("# more\n"), ok }, tools.run);
}

/** Fires the hook for the first pane with its live status. */
async function fireHook(tools: FakeTools): Promise<number> {
  const { pane_id, agent_status } = tools.panes[0];
  Deno.env.set("HERDR_PLUGIN_EVENT", "pane.agent_status_changed");
  Deno.env.set("HERDR_PLUGIN_EVENT_JSON", JSON.stringify({ data: { pane_id, agent_status } }));
  return await hook(tools.run);
}

async function files(dir: string): Promise<string[]> {
  return (await Array.fromAsync(Deno.readDir(dir))).map((e) => e.name).sort();
}

Deno.test("startWorker() moves the brief, saves the Lead chat and tells the Coder the checks", () =>
  withState(async () => {
    const tools = new FakeTools();
    const worker = await start(tools);

    assertEquals(await readWorker(worker.id), worker);
    assertEquals([worker.lead_session_id, worker.prompted], ["ses_lead", true]);
    assertEquals(await files(join(stateDir(), "tasks")), [worker.id]); // the draft is gone
    assertEquals(await Deno.readTextFile(join(workerDir(worker.id), "brief.md")), "# brief\n");
    const prompt = tools.calls.find((c) => c.startsWith("herdr agent prompt"))!;
    assertStringIncludes(prompt, "`just check`");
    assertStringIncludes(prompt, `${workerDir(worker.id)}/report.md`);
  }));

Deno.test("startWorker() tells the Coder when the project has no checks", () =>
  withState(async () => {
    const tools = new FakeTools();
    const project = { ...PROJECT, checks: "" };
    await startWorker({ project, role: "coder", briefFile: await draft() }, tools.run);
    const prompt = tools.calls.find((c) => c.startsWith("herdr agent prompt"))!;
    assertStringIncludes(prompt, "The project has no checks.");
  }));

Deno.test("startWorker() refuses a Coder before creating anything and leaves the draft", async () => {
  const cases: Array<[string, (tools: FakeTools) => void]> = [
    ["protected branch", (t) => t.branch = "trunk"],
    ["uncommitted changes", (t) => t.gitStatus = "?? notes.md\n"],
    ["git status failed", (t) => t.overrides["git status"] = { code: 128 }],
    [
      "No Herdr workspace",
      (t) => t.overrides["herdr workspace"] = { code: 0, stdout: '{"result":{"workspaces":[]}}' },
    ],
  ];
  for (const [reason, arrange] of cases) {
    await withState(async () => {
      const tools = new FakeTools();
      arrange(tools);
      await assertRejects(() => start(tools), Error, reason);
      assertEquals(await files(join(stateDir(), "tasks")), ["draft-x.md"]);
      assertEquals(tools.calls.some((c) => /create|post/.test(c)), false);
    });
  }
});

Deno.test("startWorker() allows one open Coder per project, but a Reviewer next to it", () =>
  withState(async () => {
    const tools = new FakeTools();
    const coder = await start(tools);
    await assertRejects(() => start(tools), Error, `${coder.id} is still open`);

    tools.branch = "trunk";
    tools.gitStatus = " M a.ts\n";
    const reviewer = await start(tools, "reviewer");
    const diff = await Deno.readTextFile(join(workerDir(reviewer.id), "diff.patch"));
    assertEquals(diff, "the diff\n");
    assertEquals((await openWorkers()).length, 2);
  }));

Deno.test("startWorker() removes tab, session and folder when the start fails and keeps the draft", async () => {
  const notFound = { stderr: '{"error":{"code":"agent_not_found","message":"no"}}' };
  for (const failing of ["herdr agent start", "herdr agent prompt"]) {
    await withState(async () => {
      const tools = new FakeTools();
      tools.overrides[failing] = notFound;
      await assertRejects(() => start(tools), Error, "target not found");
      assertEquals(tools.calls.slice(-2), [
        "herdr tab close w1:t1",
        "opencode api delete /api/session/ses_1",
      ]);
      assertEquals(await files(join(stateDir(), "tasks")), ["draft-x.md"]);
    });
  }
});

Deno.test("startWorker() names what a failed start could not remove and keeps the worker closable", () =>
  withState(async () => {
    const tools = new FakeTools();
    const broken = { stderr: '{"error":{"code":"internal","message":"boom"}}' };
    tools.overrides = { "herdr agent prompt": broken, "herdr tab close": broken };
    await assertRejects(() => start(tools), Error, "tab w1:t1 is still open");

    tools.overrides = {};
    const [worker] = await openWorkers();
    await closeWorker(worker.id, tools.run);
    assertEquals([tools.panes, await openWorkers()], [[], []]);
  }));

Deno.test("startWorker() wakes only for what happens after the prompt", () =>
  withState(async () => {
    const tools = new FakeTools();
    tools.afterPrompt = "blocked"; // a popup right after the prompt, before the record says so
    const { id } = await start(tools);
    const wakeId = `msg_${id.replaceAll("-", "_")}_ses_lead_r1_popup`;
    assertEquals(tools.wakes.map((w) => w.id), [wakeId]);
  }));

Deno.test("sendFollowUp() keeps the old report and counts only follow-ups to a finished one", () =>
  withState(async () => {
    const tools = new FakeTools();
    const { id } = await start(tools);
    const rounds: Array<[string, number]> = [
      ["verdict: blocked no key\n", 0],
      ["verdict: done\n", 1],
      ["verdict: blocked again\n", 1],
      ["verdict: done\n", 2],
    ];
    for (const [text, fixes] of rounds) {
      await settle(tools, id, text);
      assertEquals((await send(tools, id)).fix_rounds, fixes);
    }
    const names = await files(workerDir(id));
    assertEquals(names.includes("report.md"), false);
    assertEquals(names.filter((n) => n.startsWith("report-")).length, 4);
    assertEquals(await Deno.readTextFile(join(workerDir(id), "brief-5.md")), "# more\n");

    await settle(tools, id, "verdict: done\n");
    await assertRejects(() => send(tools, id), Error, "--ok");
    assertEquals((await send(tools, id, true)).fix_rounds, 3);
  }));

Deno.test("sendFollowUp() refuses a working, waiting, vanished or closed worker", () =>
  withState(async () => {
    const tools = new FakeTools();
    const { id } = await start(tools);
    await assertRejects(() => send(tools, id), Error, "it is working");
    tools.panes[0].agent_status = "blocked";
    await assertRejects(() => send(tools, id), Error, "waiting in a popup");
    tools.panes = [];
    await assertRejects(() => send(tools, id), Error, "its agent is gone");
    await closeWorker(id, tools.run);
    await assertRejects(() => send(tools, id), Error, `Unknown worker "${id}"`);
  }));

Deno.test("sendFollowUp() that fails never counts the old report again, but still wakes for a late finish", () =>
  withState(async () => {
    const tools = new FakeTools();
    const { id } = await start(tools);
    await settle(tools, id, "verdict: done\n");
    tools.overrides["herdr agent prompt"] = {
      stderr: '{"error":{"code":"agent_prompt_stalled","message":"stalled"}}',
    };
    await assertRejects(() => send(tools, id), Error, "stalled");
    assertEquals(await Deno.readTextFile(join(stateDir(), "tasks", "draft-x.md")), "# more\n");
    assertEquals(await Deno.readTextFile(join(workerDir(id), "brief-2.md")), "# more\n");

    const wakes = () => tools.wakes.map((w) => w.id.split("_").slice(-2).join(" "));
    assertEquals(await fireHook(tools), 0);
    await resumeWorkers(PROJECT.id, tools.run);
    assertEquals(wakes(), ["r2 stopped", "r2 stopped"]);
    await settle(tools, id, "verdict: blocked late\n");
    assertEquals(await fireHook(tools), 0);
    assertEquals(wakes().at(-1), "r2 blocked");

    tools.overrides = {};
    const retried = await send(tools, id);
    assertEquals([retried.round, retried.fix_rounds], [3, 1]);
  }, { HERDR_PLUGIN_EVENT: "", HERDR_PLUGIN_EVENT_JSON: "" }));

Deno.test("closeWorker() closes only its own tab, deletes session and folder and can be repeated after a failure", () =>
  withState(async () => {
    const tools = new FakeTools();
    const { id } = await start(tools);
    const lead = { pane_id: "w1:p9", tab_id: "w1:t9", agent_status: "idle" };
    tools.panes.unshift({ ...lead, agent_session: { value: "ses_lead" } });

    tools.overrides["opencode api delete"] = { stderr: "HTTP 500" };
    await assertRejects(() => closeWorker(id, tools.run), Error, "HTTP 500");
    assertEquals((await readWorker(id)).closed, false);

    tools.overrides["opencode api delete"] = { stdout: '{"_tag":"SessionNotFoundError"}' };
    assertEquals(await files(workerDir(id)), ["brief.md", "worker.json"]);
    await draft(); // not a worker, so it stays
    await closeWorker(id, tools.run);
    assertEquals(tools.panes.map((p) => p.tab_id), ["w1:t9"]);
    assertEquals(await files(join(stateDir(), "tasks")), ["draft-x.md"]);
  }));

Deno.test("closeWorker() marks the worker closed before it closes the tab", () =>
  withState(async () => {
    const tools = new FakeTools();
    const { id } = await start(tools);
    const closed: boolean[] = [];
    tools.onCall = async (call) => {
      if (call.startsWith("herdr tab close")) closed.push((await readWorker(id)).closed);
    };
    await closeWorker(id, tools.run);
    assertEquals(closed, [true]);
  }));

Deno.test("closeWorker() closes the session's pane, never another one with the saved pane id", () =>
  withState(async () => {
    const tools = new FakeTools();
    const { id, session_id } = await start(tools);
    const shell = { pane_id: "w1:p1", tab_id: "w1:t1", agent_status: "unknown" };
    const own = { ...shell, pane_id: "w1:p5", tab_id: "w1:t5" };
    const neighbour = { ...shell, pane_id: "w1:p6", tab_id: "w1:t5" };
    tools.panes = [shell, { ...own, agent_session: { value: session_id } }, neighbour];

    assertEquals(await closeWorker(id, tools.run), null);
    assertEquals(tools.panes, [shell, neighbour]);
  }));

Deno.test("closeWorker() deletes the folder even when it warns that the tab may still be open", async () => {
  for (const [socket, warning] of [["/s1", "tab w1:t1 was left open"], ["/s2", "session at /s1"]]) {
    await withState(async () => {
      const tools = new FakeTools();
      const { id } = await start(tools);
      const shell = { pane_id: "w1:p1", tab_id: "w1:t1", agent_status: "unknown" };
      tools.panes = [shell];
      Deno.env.set("HERDR_SOCKET_PATH", socket);

      assertStringIncludes((await closeWorker(id, tools.run))!, warning);
      assertEquals(tools.panes, [shell]);
      assertEquals(await files(join(stateDir(), "tasks")), []);
    });
  }
});
