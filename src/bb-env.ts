// What a `bb` command needs to ask the bb this plugin runs in. bb's server gives
// its plugins its port but not its address, and without one the command asks
// whatever bb is on the usual port.

/** The environment for running `bb` from the server. An address already set wins. */
export function bbEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const port = env.BB_SERVER_PORT ?? "";
  return env.BB_SERVER_URL || !/^\d+$/.test(port) ? env : { ...env, BB_SERVER_URL: `http://127.0.0.1:${port}` };
}
