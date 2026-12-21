import { assertEquals } from "@std/assert";
import { protectedBranchReason } from "./branch.ts";

Deno.test("protectedBranchReason() refuses protected, default and detached branches only", () => {
  assertEquals(protectedBranchReason("feat/x", "main"), null);
  assertEquals(protectedBranchReason("main", null), 'the checkout is on protected branch "main"');
  assertEquals(protectedBranchReason("trunk", null), 'the checkout is on protected branch "trunk"');
  assertEquals(
    protectedBranchReason("release", "release"),
    'the checkout is on protected branch "release"',
  );
  assertEquals(protectedBranchReason(null, "main"), "the checkout is on a detached HEAD");
});
