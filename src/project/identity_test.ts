import { assertEquals } from "@std/assert";
import type { Project } from "./config.ts";
import { projectContaining, projectName, resolveProject } from "./identity.ts";

function project(id: string, name: string): Project {
  return {
    id,
    name,
    checks: "true",
    models: { lead: "p/m", coder: "p/m", reviewer: "p/m" },
    tracker: null,
  };
}

Deno.test("projectName() is relative to the first root only, else the absolute path", () => {
  assertEquals(projectName("/work/acme/shop", ["/work"]), "acme/shop");
  assertEquals(projectName("/b/acme/shop", ["/a", "/b"]), "/b/acme/shop");
  assertEquals(projectName("/a/shop", []), "/a/shop");
  assertEquals(projectName("/work", ["/work"]), "/work");
  assertEquals(projectName("/work2/shop", ["/work"]), "/work2/shop");
  assertEquals(projectName("/elsewhere/shop", ["/work"]), "/elsewhere/shop");
});

Deno.test("resolveProject() matches exact name or path, unique last segment, else returns candidates", () => {
  const api = project("/r/owner/shop/api", "owner/shop/api");
  const web = project("/r/owner/shop/web", "owner/shop/web");
  const otherApi = project("/r/acme/billing/api", "acme/billing/api");
  const all = [api, web, otherApi];

  assertEquals(resolveProject("owner/shop/api", all), { project: api });
  assertEquals(resolveProject("/r/owner/shop/api", all), { project: api });
  assertEquals(resolveProject("web", all), { project: web });
  assertEquals(resolveProject("api", all), { candidates: [api, otherApi] });
  assertEquals(resolveProject("nope", all), { candidates: [] });
  const plain = project("/home/u/x", "/home/u/x");
  assertEquals(resolveProject("x", [plain]), { project: plain });
  assertEquals(resolveProject("/home/u/x", [plain]), { project: plain });
});

Deno.test("projectContaining() finds the innermost project around a folder, not a sibling prefix", () => {
  const outer = project("/r/shop", "shop");
  const inner = project("/r/shop/api", "shop/api");
  const projects = [outer, inner];
  assertEquals(projectContaining("/r/shop", projects), outer);
  assertEquals(projectContaining("/r/shop/web/src", projects), outer);
  assertEquals(projectContaining("/r/shop/api/src", projects), inner);
  assertEquals(projectContaining("/r/shop2", projects), undefined);
});
