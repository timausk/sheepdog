// Shared by the worker tests: a temporary state directory and a fake Herdr, OpenCode and git.
import { join } from "@std/path";
import type { Project } from "../project/config.ts";
import type { Result, Runner } from "../run.ts";
import type { Pane, Worker } from "./worker.ts";
import { stateDir } from "../project/config.ts";
import { workerDir } from "./worker.ts";

/** Never registered: tests pass it in directly, and `/repo` does not exist. */
export const PROJECT: Project = {
  id: "/repo",
  name: "acme/shop",
  checks: "just check",
  models: { lead: "p/lead", coder: "p/coder", reviewer: "p/reviewer" },
  tracker: null,
};

/** Runs `test` with a temp `HOME`, Herdr's socket `/s1`, the Lead chat `ses_lead` and `env`; restores all of it. */
export async function withState(
  test: () => Promise<void>,
  env: Record<string, string> = {},
): Promise<void> {
  const before = Deno.env.toObject();
  const values: Record<string, string> = {
    HOME: await Deno.makeTempDir(),
    HERDR_SOCKET_PATH: "/s1",
    HERDR_BIN_PATH: "herdr",
    OPENCODE_SESSION_ID: "ses_lead",
    ...env,
  };
  for (const [key, value] of Object.entries(values)) Deno.env.set(key, value);
  try {
    await Deno.mkdir(join(stateDir(), "tasks"), { recursive: true });
    await test();
  } finally {
    for (const key of Object.keys(values)) {
      if (before[key] === undefined) Deno.env.delete(key);
      else Deno.env.set(key, before[key]);
    }
  }
}

/** Writes a draft brief and returns its path. */
export async function draft(text = "# brief\n"): Promise<string> {
  const path = join(stateDir(), "tasks", "draft-x.md");
  await Deno.writeTextFile(path, text);
  return path;
}

/** Overwrites the worker's `report.md`. */
export async function report(worker: Worker, text: string): Promise<void> {
  await Deno.writeTextFile(join(workerDir(worker.id), "report.md"), text);
}

/** Fake tools: `git`, Herdr with one workspace, and OpenCode; tests change its fields as they go. */
export class FakeTools {
  branch = "feat/x";
  gitStatus = "";
  /** Status the worker shows once the prompt has returned. */
  afterPrompt = "working";
  panes: Pane[] = [];
  calls: string[] = [];
  wakes: Array<{ path: string; id: string }> = [];
  /** Answers for calls that start with the key, instead of the usual ones. */
  overrides: Record<string, Partial<Result>> = {};
  /** Runs before each call is answered. */
  onCall: (call: string) => Promise<void> = () => Promise.resolve();
  #created = 0;

  run: Runner = async (cmd, args) => {
    const call = [cmd, ...args].join(" ").replace("git -C /repo", "git");
    this.calls.push(call);
    await this.onCall(call);
    const key = Object.keys(this.overrides).find((k) => call.startsWith(k));
    if (key) return { code: 1, stdout: "", stderr: "", ...this.overrides[key] };
    return { code: 0, stdout: this.#answer(call, args), stderr: "" };
  };

  #answer(call: string, args: string[]): string {
    if (call.startsWith("git symbolic-ref")) return call.endsWith(" HEAD") ? this.branch : "";
    if (call.startsWith("git status")) return this.gitStatus;
    if (call.startsWith("git diff")) return "the diff\n";
    if (call.startsWith("opencode api post /api/session ")) {
      return JSON.stringify({ data: { id: `ses_${++this.#created}` } });
    }
    if (call.startsWith("opencode api post")) {
      this.wakes.push({ path: args[2], id: JSON.parse(args[4]).id });
    }
    return JSON.stringify({ result: this.#herdr(call, args) });
  }

  #herdr(call: string, args: string[]): unknown {
    if (call === "herdr workspace list") {
      return { workspaces: [{ workspace_id: "w1", label: PROJECT.name }] };
    }
    if (call.startsWith("herdr tab create")) {
      const [pane_id, tab_id] = [`w1:p${this.#created}`, `w1:t${this.#created}`];
      return { tab: { tab_id }, root_pane: { pane_id } };
    }
    if (call.startsWith("herdr agent start")) {
      const pane_id = args[args.indexOf("--pane") + 1];
      const value = args[args.indexOf("--session") + 1];
      const tab_id = pane_id.replace("p", "t");
      this.panes.push({ pane_id, tab_id, agent_status: "idle", agent_session: { value } });
    }
    if (call.startsWith("herdr agent prompt")) {
      this.panes.find((p) => p.pane_id === args[2])!.agent_status = this.afterPrompt;
    }
    if (call.startsWith("herdr tab close")) {
      this.panes = this.panes.filter((p) => p.tab_id !== args[2]);
    }
    if (call.startsWith("herdr pane close")) {
      this.panes = this.panes.filter((p) => p.pane_id !== args[2]);
    }
    return { agents: this.panes, panes: this.panes };
  }
}
