/**
 * Environment variables are named `AUDREAM_*`. The two earlier names keep
 * working, newest first: `envVar("AUDREAM_PORT")` reads `AUDREAM_PORT`, then
 * `MIRLI_PORT`, then `SOUNDBOX_PORT`. The new name wins when several are set,
 * so an existing start script, Dockerfile, compose file or MCP client config
 * carries on as is.
 */
export function envVar(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  for (const candidate of [name, ...legacyNames(name)]) {
    const value = env[candidate];
    if (value !== undefined) return value;
  }
  return undefined;
}

/** The pre-rename spellings of one variable, newest first. */
export function legacyNames(name: string): string[] {
  if (name.startsWith("AUDREAM_")) {
    const rest = name.slice("AUDREAM_".length);
    return [`MIRLI_${rest}`, `SOUNDBOX_${rest}`];
  }
  if (name.startsWith("MIRLI_")) return [`SOUNDBOX_${name.slice("MIRLI_".length)}`];
  return [];
}

/** `AUDREAM_X` → `MIRLI_X`, the immediately previous spelling. */
export function legacyName(name: string): string {
  return legacyNames(name)[0] ?? name;
}
