import { assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import {
  changeSetting,
  pickModel,
  pickModels,
  pickProject,
  setupPluginLink,
  suggestRoot,
  verifyHerdr,
} from "./cli.ts";
import type { Project } from "./project/config.ts";
import type { Result, Runner } from "./run.ts";

function project(id: string, name: string): Project {
  return {
    id,
    name,
    checks: "true",
    models: { lead: "p/m", coder: "p/m", reviewer: "p/m" },
    tracker: null,
  };
}

function answers(...replies: string[]) {
  const asked: string[] = [];
  const ask = (q: string) => {
    asked.push(q);
    return Promise.resolve(replies.shift() ?? "");
  };
  return { ask, asked };
}

function noAdd(): Promise<Project> {
  return Promise.reject(new Error("Cannot run project add in this test"));
}

Deno.test("pickProject() asks among last-segment candidates", async () => {
  const api = project("/r/owner/shop/api", "owner/shop/api");
  const other = project("/r/acme/billing/api", "acme/billing/api");
  const { ask, asked } = answers("2");
  assertEquals(
    await pickProject("api", { projects: [api, other], ask, add: noAdd }),
    other,
  );
  assertEquals(asked.length, 1);
  await assertRejects(
    () =>
      pickProject("api", {
        projects: [api, other],
        ask: answers("7").ask,
        add: noAdd,
      }),
    Error,
    "Cannot pick project",
  );
});

Deno.test("pickProject() finds a registered directory via its real path, also through a symlink", async () => {
  const tmp = await Deno.makeTempDir(); // on macOS under /var → /private/var
  const real = await Deno.realPath(tmp);
  const link = join(tmp, "link");
  await Deno.mkdir(join(tmp, "repo"));
  await Deno.symlink(join(tmp, "repo"), link);
  const registered = project(join(real, "repo"), "repo");
  const { ask, asked } = answers();

  const options = { projects: [registered], ask, add: noAdd };
  assertEquals(await pickProject(join(tmp, "repo"), options), registered);
  assertEquals(await pickProject(link, options), registered);
  assertEquals(asked, []);
});

Deno.test("pickProject() offers project add for an unregistered directory", async () => {
  const dir = await Deno.makeTempDir();
  const added: string[] = [];
  const add = (path: string) => {
    added.push(path);
    return Promise.resolve(project(path, path));
  };

  const yes = answers("y");
  assertEquals(
    (await pickProject(dir, { projects: [], ask: yes.ask, add }))?.id,
    await Deno.realPath(dir),
  );
  assertEquals(added, [await Deno.realPath(dir)]);
  assertEquals(yes.asked[0].includes("not registered"), true);

  assertEquals(
    await pickProject(dir, { projects: [], ask: answers("n").ask, add }),
    null,
  );
  assertEquals(added.length, 1);

  await assertRejects(
    () =>
      pickProject("/no/such/dir", {
        projects: [],
        ask: answers().ask,
        add: noAdd,
      }),
    Error,
    "Unknown project",
  );
});

Deno.test("suggestRoot() matches the folder name case-insensitively and keeps the candidate order", async () => {
  const home = await Deno.realPath(await Deno.makeTempDir());
  assertEquals(await suggestRoot(home), home); // nothing to suggest yet

  await Deno.mkdir(join(home, "PROJECTS"));
  await Deno.mkdir(join(home, "Dev"));
  assertEquals(await suggestRoot(home), join(home, "Dev")); // real name, not the candidate; dev beats projects

  await Deno.writeTextFile(join(home, "src"), ""); // a file is no folder
  assertEquals(await suggestRoot(home), join(home, "Dev"));
});

Deno.test("suggestRoot() returns <home>/development when only that folder exists", async () => {
  const home = await Deno.realPath(await Deno.makeTempDir());
  await Deno.mkdir(join(home, "development"));
  assertEquals(await suggestRoot(home), join(home, "development"));
});

Deno.test("suggestRoot() keeps the on-disk spelling of a Development folder", async () => {
  const home = await Deno.realPath(await Deno.makeTempDir());
  await Deno.mkdir(join(home, "Development"));
  assertEquals(await suggestRoot(home), join(home, "Development"));
});

/** Fake Herdr: `--version` returns `version`, the integration is current. */
function fakeHerdr(version: Partial<Result>): Runner {
  return (_cmd, args) =>
    Promise.resolve(
      args[0] === "--version"
        ? { code: 0, stdout: "", stderr: "", ...version }
        : { code: 0, stdout: "opencode: current\n", stderr: "" },
    );
}

Deno.test("verifyHerdr() accepts 0.9.5 and newer, rejects older and unreadable versions", async () => {
  assertEquals(await verifyHerdr(fakeHerdr({ stdout: "herdr 0.10.0\n" })), []);
  assertEquals(await verifyHerdr(fakeHerdr({ stdout: "herdr 0.9.4\n" })), [
    "Herdr is too old: found 0.9.4, need 0.9.5",
  ]);
  assertEquals(await verifyHerdr(fakeHerdr({ stdout: "herdr dev\n" })), [
    "Cannot read Herdr version: herdr dev",
  ]);
});

Deno.test("setupPluginLink() reports missing Herdr and skips plugin link", async () => {
  const calls: string[] = [];
  const runner: Runner = (cmd, args) => {
    calls.push(`${cmd} ${args.join(" ")}`);
    if (cmd === "herdr") {
      return Promise.resolve({
        code: 127,
        stdout: "",
        stderr: 'Cannot find command "herdr"',
      });
    }
    if (cmd === "opencode") {
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    }
    return Promise.resolve({
      code: 1,
      stdout: "",
      stderr: "unexpected command",
    });
  };
  const pluginDir = await Deno.makeTempDir();

  const result = await setupPluginLink(runner, { pluginDir });
  assertEquals(result.problems, [
    'Cannot read Herdr version: Cannot find command "herdr"',
  ]);
  // A skip is only the problems restated; the test above pins plugin link is not run.
  assertEquals(result.message.startsWith("skipped Herdr plugin link:"), true);
  assertEquals(calls.some((c) => c.includes("plugin link")), false);
});

Deno.test("pickModel() offers the current model first in fzf and returns null after Esc", async () => {
  const offered: string[][] = [];
  const fzf = (picked: string | null) => (_question: string, options: string[]) => {
    offered.push(options);
    return Promise.resolve({ picked });
  };
  const { ask, asked } = answers();
  const models = ["p/a", "p/b", "p/c"];

  assertEquals(await pickModel("coder", models, { current: "p/b", ask, fzf: fzf("p/c") }), "p/c");
  assertEquals(offered, [["p/b", "p/a", "p/c"]]);
  assertEquals(await pickModel("coder", models, { current: "p/b", ask, fzf: fzf(null) }), null);
  assertEquals(asked, []);
});

Deno.test("pickModel() without fzf takes a listed number, a typed model or an empty answer", async () => {
  const fzf = () => Promise.resolve(null);
  const pick = (models: string[], ...replies: string[]) =>
    pickModel("coder", models, { current: "p/b", ask: answers(...replies).ask, fzf });

  assertEquals(await pick(["p/a", "p/b"], "9", "nonsense", "2"), "p/a"); // p/b is listed first
  assertEquals(await pick(["p/a", "p/b"], "x/y"), "x/y");
  assertEquals(await pick(["p/a", "p/b"], ""), null);
  assertEquals(await pick([], "x/y"), "x/y");
});

Deno.test("pickModels() asks to retry a role without a model, keeps earlier picks and aborts on n", async () => {
  const fzf = () => Promise.resolve(null);
  const listModels = () => Promise.resolve(["p/a", "p/b"]);
  const retry = "No model for coder. Try again? (Y/n)";

  const { ask, asked } = answers("1", "", "", "", "y", "2", "1");
  assertEquals(await pickModels(undefined, { ask, fzf, listModels }), {
    lead: "p/a",
    coder: "p/b",
    reviewer: "p/a",
  });
  assertEquals(asked.filter((q) => q.startsWith("No model")), [retry, retry]);

  await assertRejects(
    () => pickModels(undefined, { ask: answers("1", "", "n").ask, fzf, listModels }),
    Error,
    "Cannot register project: no model picked for coder",
  );

  const old = project("/r/api", "api");
  const kept = answers();
  assertEquals(await pickModels(old, { ask: kept.ask, fzf, listModels }), old.models);
  assertEquals(kept.asked.length, 3); // one picker per role, no retry question
});

Deno.test("changeSetting() changes only the picked setting and nothing after a cancel", async () => {
  const old = project("/r/api", "api");
  const change = async (...replies: string[]) => {
    const { ask } = answers(...replies);
    const fzf = () => Promise.resolve(null);
    const listModels = () => Promise.resolve(["p/m", "p/n"]);
    return (await changeSetting(old, { ask, fzf, listModels }))?.project;
  };

  assertEquals(await change("1", "just check"), { ...old, checks: "just check" });
  assertEquals(await change("1", ""), { ...old, checks: "" });
  assertEquals(await change("3", "2"), { ...old, models: { ...old.models, coder: "p/n" } });
  assertEquals(await change(""), undefined);
  assertEquals(await change("3", ""), undefined);
});
