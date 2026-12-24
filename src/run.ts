// Every external command (git, herdr, opencode) goes through a Runner; only the interactive ones (fzf, the
// Lead in the user's own terminal) do not.

/** Exit code and decoded output of one command; a missing command is code 127. */
export type Result = { code: number; stdout: string; stderr: string };
/** Runs one external command. Tests pass a stand-in, so they never touch the real Herdr, OpenCode or git. */
export type Runner = (cmd: string, args: string[]) => Promise<Result>;

/** Runs `cmd` and captures its output; a missing command yields code 127 instead of throwing. */
export async function run(
  cmd: string,
  args: string[],
): Promise<Result> {
  try {
    const out = await new Deno.Command(cmd, {
      args,
      stdout: "piped",
      stderr: "piped",
    }).output();
    const text = new TextDecoder();
    return {
      code: out.code,
      stdout: text.decode(out.stdout),
      stderr: text.decode(out.stderr),
    };
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      return { code: 127, stdout: "", stderr: `Cannot find command "${cmd}"` };
    }
    throw e;
  }
}
