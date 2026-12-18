import { assertEquals, assertRejects } from "@std/assert";
import type { Project } from "./config.ts";
import { assignId, locate, parseRemote, resolveProject } from "./identity.ts";
import type { Runner } from "../run.ts";

Deno.test("parseRemote() normalises ssh, scp-like and https remotes", () => {
  const shop = { host: "gitlab.com", path: "owner/shop" };
  assertEquals(parseRemote("git@gitlab.com:owner/shop.git"), shop);
  assertEquals(parseRemote("ssh://git@gitlab.com:2222/owner/shop.git"), shop);
  assertEquals(parseRemote("https://gitlab.com/owner/shop.git"), shop);
  assertEquals(parseRemote("https://user@GitLab.com/owner/shop/"), shop);
  assertEquals(parseRemote("gitlab.com:owner/shop"), shop);
  assertEquals(
    parseRemote("git@gitlab.com:group/sub/shop.git")?.path,
    "group/sub/shop",
  );
  assertEquals(parseRemote("/srv/git/shop.git"), null);
  assertEquals(parseRemote("file:///srv/git/shop.git"), null);
});

/** Fake git: `remotes` maps a directory to its origin URL; absent = not a git repo. */
function fakeGit(remotes: Record<string, string>, prefix = ""): Runner {
  return (_cmd, [, dir, ...args]) => {
    const url = remotes[dir];
    const ok = (stdout: string) =>
      Promise.resolve({ code: 0, stdout, stderr: "" });
    if (url === undefined) {
      return Promise.resolve({ code: 128, stdout: "", stderr: "not a repo" });
    }
    if (args[0] === "rev-parse") return ok(prefix);
    if (args[0] === "remote" && args.length === 1) {
      return ok(url ? "origin\n" : "");
    }
    return ok(url + "\n");
  };
}

Deno.test("locate() uses the remote path plus subdirectory, otherwise the absolute path", async () => {
  const dir = await Deno.realPath(await Deno.makeTempDir());
  const ssh = { [dir]: "git@gitlab.com:owner/shop.git" };
  assertEquals(await locate(dir, fakeGit(ssh, "api/\n")), {
    id: "owner/shop/api",
    host: "gitlab.com",
    path: dir,
  });
  assertEquals((await locate(dir, fakeGit(ssh, "\n"))).id, "owner/shop");
  assertEquals(await locate(dir, fakeGit({})), {
    id: dir,
    host: null,
    path: dir,
  });
  assertEquals((await locate(dir, fakeGit({ [dir]: "" }))).id, dir);
});

function project(id: string, path: string, aliases: string[] = []): Project {
  return {
    id,
    path,
    aliases,
    checks: "true",
    models: { lead: "p/m", coder: "p/m", reviewer: "p/m" },
    tracker: null,
  };
}

Deno.test("assignId() adds the host only for a real collision", async () => {
  const a = await Deno.realPath(await Deno.makeTempDir());
  const b = await Deno.realPath(await Deno.makeTempDir());
  const run = fakeGit({
    [a]: "git@gitlab.com:owner/shop.git",
    [b]: "git@codeberg.org:owner/shop.git",
  });
  const here = { id: "owner/shop", host: "codeberg.org", path: b };

  assertEquals(await assignId(here, { projects: [], run }), "owner/shop");
  assertEquals(
    await assignId(here, { projects: [project("owner/shop", b)], run }),
    "owner/shop",
  );
  assertEquals(
    await assignId(here, { projects: [project("owner/shop", a)], run }),
    "codeberg.org/owner/shop",
  );

  const sameHost = fakeGit({ [a]: "https://codeberg.org/owner/shop", [b]: "" });
  await assertRejects(() =>
    assignId(here, { projects: [project("owner/shop", a)], run: sameHost })
  );
  await assertRejects(() =>
    assignId(here, { projects: [project("owner/shop", "/gone")], run })
  );
});

Deno.test("resolveProject() matches full ID, unique last segment or alias, else returns candidates", () => {
  const api = project("owner/shop/api", "/a", ["shop-api"]);
  const web = project("owner/shop/web", "/w");
  const otherApi = project("acme/billing/api", "/b", ["bill"]);
  const all = [api, web, otherApi];

  assertEquals(resolveProject("owner/shop/api", all), { project: api });
  assertEquals(resolveProject("web", all), { project: web });
  assertEquals(resolveProject("bill", all), { project: otherApi });
  assertEquals(resolveProject("shop-api", all), { project: api });
  assertEquals(resolveProject("api", all), { candidates: [api, otherApi] });
  assertEquals(resolveProject("nope", all), { candidates: [] });
  const plain = project("/home/u/x", "/home/u/x");
  assertEquals(resolveProject("x", [plain]), { project: plain });
});

Deno.test("resolveProject() prefers a unique alias over an ambiguous last segment", () => {
  const a = project("a/api", "/w/a", ["api"]);
  const b = project("b/api", "/w/b");
  assertEquals(resolveProject("api", [a, b]), { project: a });
});
