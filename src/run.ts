// Every external command (git, herdr, opencode) goes through a Runner so tests can fake it.

/** Exit code and decoded output of one external command. */
/** Exit code and decoded output of one command; a missing command is code 127. */
export type Result = { code: number; stdout: string; stderr: string };
/** Runs an external command; `run` in production, a fake in tests. */
/** The seam for external commands: Herdr, OpenCode and git calls go through it so tests fake them. */
export type Runner = (cmd: string, args: string[]) => Promise<Result>;

/** Runs `cmd` and captures its output; a missing command yields code 127 instead of throwing. */
export async function run(cmd: string, args: string[]): Promise<Result> {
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
