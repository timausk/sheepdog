// Refuses a task start when the project checkout sits on a protected branch. Fails closed on a
// detached HEAD, so a missing branch is never taken for a safe one.

const PROTECTED = ["main", "master", "develop", "trunk"];

/** Why the branch may not be used, or null when it is safe for a worker. */
export function protectedBranchReason(
  branch: string | null,
  defaultBranch: string | null,
): string | null {
  if (!branch) return "the checkout is on a detached HEAD";
  const name = branch.replace(/^refs\/heads\//, "");
  if (name === defaultBranch || PROTECTED.includes(name)) {
    return `the checkout is on protected branch "${name}"`;
  }
  return null;
}
