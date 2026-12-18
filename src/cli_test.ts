import { assertEquals, assertRejects } from "@std/assert";
import { join } from "@std/path";
import { pickProject, verifyHerdr } from "./cli.ts";
import type { Project } from "./project/config.ts";
import type { Result, Runner } from "./run.ts";

function project(id: string, path: string): Project {
  return {
    id,
    path,
    aliases: [],
    checks: "true",
    models: { lead: "p/m", coder: "p/m", reviewer: "p/m" },
    tracker: null,
  };
}

/** Scripted answers; records every question asked. */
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
  const api = project("owner/shop/api", "/a");
  const other = project("acme/billing/api", "/b");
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
  const registered = project("owner/repo", join(real, "repo"));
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
    (await pickProject(dir, { projects: [], ask: yes.ask, add }))?.path,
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

/** Fake herdr: `--version` returns `version`, the OpenCode integration is current. */
function fakeHerdr(version: Partial<Result>): Runner {
  return (_cmd, args) =>
    Promise.resolve(
      args[0] === "--version"
        ? { code: 0, stdout: "", stderr: "", ...version }
        : { code: 0, stdout: "opencode: current\n", stderr: "" },
    );
}

Deno.test("verifyHerdr() accepts 0.9.5 and newer, rejects older and unreadable versions", async () => {
  assertEquals(
    await verifyHerdr(fakeHerdr({ stdout: "herdr 0.9.5 (abc)\n" })),
    [],
  );
  assertEquals(await verifyHerdr(fakeHerdr({ stdout: "herdr 0.10.0\n" })), []);
  assertEquals(await verifyHerdr(fakeHerdr({ stdout: "herdr 0.9.4\n" })), [
    "Herdr is too old: found 0.9.4, need 0.9.5",
  ]);
  assertEquals(await verifyHerdr(fakeHerdr({ stdout: "herdr dev\n" })), [
    "Cannot read Herdr version: herdr dev",
  ]);
  assertEquals(
    await verifyHerdr(fakeHerdr({ code: 127, stderr: "Cannot find command" })),
    [
      "Cannot read Herdr version: Cannot find command",
    ],
  );
});
