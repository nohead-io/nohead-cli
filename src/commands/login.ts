import type { Command } from "commander"

import {
  configPath,
  connectionFor,
  readConfig,
  savedConnection,
  savedKey,
  signedInToSeveralApis,
  writeConfig,
} from "../config.ts"
import {
  createApi,
  DEFAULT_API_URL,
  envVar,
  origin,
  requireSecureUrl,
  type CommandContext,
} from "../context.ts"
import { unwrap } from "../errors.ts"
import { usageError } from "../input.ts"
import {
  finishLogin,
  oauthLogin,
  revokeConnection,
  type SavedConnection,
} from "../oauth-login.ts"
import { printNotice, printResult, styled } from "../output.ts"
import { describeSource } from "../project.ts"

export function registerLogin(program: Command, context: () => CommandContext) {
  program
    .command("login")
    .description(
      "Sign in with the browser, choosing the projects and what the CLI may do; a project API key piped in is checked and saved as it is (echo $KEY | nohead login)"
    )
    .option(
      "--code <code>",
      "finish a sign-in left waiting with the code its page showed (no browser or terminal here, as for a coding agent)"
    )
    .action(async ({ code }: { code?: string }) => {
      const ctx = context()
      const { runtime } = ctx
      // Before signing in: a broken config file couldn't save it.
      ctx.config()
      const apiUrl = envVar(runtime.env, "NOHEAD_API_URL") ?? DEFAULT_API_URL
      requireSecureUrl(apiUrl)
      if (code !== undefined) {
        const waiting = (await readConfig(runtime)).pending?.[origin(apiUrl)]
        if (!waiting)
          throw usageError(
            "No sign-in is waiting for a code: run nohead login first"
          )
        return saveConnection(
          ctx,
          apiUrl,
          await finishLogin(runtime, waiting, code)
        )
      }

      // A key piped in (echo $KEY | nohead login), as CI does, is checked
      // and saved for its project. Otherwise, at a terminal or with nothing
      // on stdin (a coding agent), the person signs in with the browser.
      const raw = runtime.stdinIsTTY ? "" : await readPiped(ctx)
      const piped = raw.trim()
      // Something piped in that holds no key is a mistake (an unset
      // variable in `echo "$KEY"`), not a person waiting to sign in; and
      // in CI there is no one to approve a browser sign-in.
      if (raw && !piped)
        throw usageError("No API key given on stdin (is the variable set?)")
      if (!piped && runtime.env.CI)
        throw usageError(
          "No API key given: in CI, set NOHEAD_API_KEY (or pipe a key in) instead of signing in with the browser"
        )
      if (piped) return saveKey(ctx, apiUrl, piped)

      const result = await oauthLogin(ctx, apiUrl)
      if ("access_token" in result) return saveConnection(ctx, apiUrl, result)
      // No browser here and no terminal: waiting for `nohead login --code`
      // (and no longer for any that expired).
      const config = await readConfig(runtime)
      const now = runtime.now().getTime()
      config.pending = Object.fromEntries(
        Object.entries(config.pending ?? {}).filter(
          ([, waiting]) => Date.parse(waiting.expires_at) > now
        )
      )
      config.pending[origin(apiUrl)] = result
      await writeConfig(runtime, config)
      // The instructions went to stderr; --json also says what it awaits.
      if (ctx.options.json)
        printResult(ctx, { api_url: apiUrl, waiting_for_code: true }, () => "")
    })

  program
    .command("logout")
    .description(
      "Sign the CLI out of the API in use, or forget the API key saved for the project in use (revoke a key in the web app)"
    )
    .action(async () => {
      const ctx = context()
      const { runtime } = ctx
      const config = ctx.config()
      // What commands use, whatever NOHEAD_API_KEY says: the key saved for
      // the project in use, or else the connection.
      // A nohead.json that can't be read leaves the connection to sign out of.
      let project: string | undefined
      try {
        project = ctx.savedProjectChoice()?.project
      } catch (error) {
        if (!connectionFor(config, envVar(runtime.env, "NOHEAD_API_URL")))
          throw error
      }
      const key = project ? savedKey(config, project) : undefined
      const connection = key
        ? undefined
        : connectionFor(config, envVar(runtime.env, "NOHEAD_API_URL"))
      if (connection) {
        const revoked = await revokeConnection(runtime, connection)
        // As it is now: a command may have saved refreshed tokens meanwhile.
        const latest = await readConfig(runtime)
        delete latest.connections[origin(connection.api_url)]
        await writeConfig(runtime, latest)
        printResult(
          ctx,
          { api_url: connection.api_url, removed: true, revoked },
          () =>
            revoked
              ? `Signed out of ${connection.api_url}.`
              : `Forgot the sign-in for ${connection.api_url}; it couldn't be revoked now, so it ends when unused for 90 days, or revoke it under Connected apps in the web app.`
        )
        return
      }
      if (
        !key &&
        signedInToSeveralApis(config, envVar(runtime.env, "NOHEAD_API_URL"))
      )
        throw usageError(
          "Signed in to several APIs: set NOHEAD_API_URL to the one to sign out of"
        )
      if (project && key) {
        const latest = await readConfig(runtime)
        delete latest.keys[project]
        await writeConfig(runtime, latest)
      }
      printResult(
        ctx,
        { project_id: project ?? null, removed: Boolean(key) },
        () =>
          !project
            ? "Not signed in."
            : key
              ? `Forgot the API key${key.name ? ` ${key.name}` : ""} saved for project ${project} (${configPath(runtime.env)}). The key stays valid until you revoke it in the web app.`
              : `No API key saved for project ${project}.`
      )
    })
}

/** A project API key piped in, checked, then saved for its project. */
async function saveKey(ctx: CommandContext, apiUrl: string, token: string) {
  const { runtime, options } = ctx
  const api = createApi({
    baseUrl: apiUrl,
    apiKey: token,
    fetch: runtime.fetch,
  })
  const me = await unwrap(api.me.get())
  if (!me.api_key)
    throw usageError(
      "That is not a project API key; log in with one from the web app (API keys)"
    )
  const project = me.api_key.project_id
  // As it is now: other keys may have been saved meanwhile.
  const config = await readConfig(runtime)
  // One key per project: logging in again for it replaces the old one.
  const replaced = savedKey(config, project) !== undefined
  config.keys[project] = {
    api_url: apiUrl,
    api_key: token,
    name: me.api_key.name,
  }
  const path = await writeConfig(runtime, config)
  printResult(
    ctx,
    {
      api_url: apiUrl,
      project_id: project,
      api_key: { id: me.api_key.id, name: me.api_key.name },
      replaced,
      config: path,
    },
    () =>
      [
        `Logged in to ${apiUrl} with API key ${me.api_key?.name} (project ${project}).`,
        `${replaced ? "Replaced the saved key" : "Saved the key"} for project ${project} in ${path}.`,
      ].join("\n")
  )
  // The key went under its own project, which may not be the one this
  // folder (or --project, NOHEAD_PROJECT) asks for.
  const wanted = wantedProject(ctx)
  if (wanted && wanted.project !== project && !options.json)
    printNotice(
      ctx,
      `Commands here use project ${wanted.project} (from ${describeSource(wanted)}), not ${project}: log in to it too, or choose ${project} with --project.`
    )
  if (envVar(runtime.env, "NOHEAD_API_KEY") && !options.json)
    printNotice(
      ctx,
      "NOHEAD_API_KEY is set, so commands use it rather than the saved key until you unset it."
    )
}

/**
 * The project chosen for this folder (--project, NOHEAD_PROJECT or the
 * nearest nohead.json), if one is, before this login.
 */
function wantedProject(ctx: CommandContext) {
  try {
    const choice = ctx.savedProjectChoice()
    return choice?.project && choice.source !== "only_saved_key"
      ? choice
      : undefined
  } catch {
    return undefined // several keys, none chosen: nothing asked for yet
  }
}

/**
 * What is piped in, read to its end. A pipe left open (`ssh host nohead
 * login` without -t) never ends: after a second, say what is being waited
 * for.
 */
async function readPiped(ctx: CommandContext): Promise<string> {
  const waiting = setTimeout(
    () =>
      printNotice(
        ctx,
        "Waiting for an API key on stdin… (close it, or run in a terminal, to sign in with the browser)"
      ),
    1000
  )
  try {
    return await ctx.runtime.readStdin()
  } finally {
    clearTimeout(waiting)
  }
}

/** A path under the home folder as ~/…, as a person reads it. */
function homeRelative(env: CommandContext["runtime"]["env"], path: string) {
  const home = env.HOME
  return home && path.startsWith(`${home}/`)
    ? `~${path.slice(home.length)}`
    : path
}

/** A new connection, saved for its API (replacing any earlier one there). */
async function saveConnection(
  ctx: CommandContext,
  apiUrl: string,
  connection: SavedConnection
) {
  const { runtime, options } = ctx
  // Saved first: the code is spent, so the tokens are the sign-in. As the
  // config is now: something else may have been saved meanwhile.
  const config = await readConfig(runtime)
  const replaced = savedConnection(config, apiUrl) !== undefined
  config.connections[origin(apiUrl)] = connection
  delete config.pending?.[origin(apiUrl)]
  const path = await writeConfig(runtime, config)
  // Who signed in, to say so; the sign-in stands without it.
  const me = await unwrap(
    createApi({
      baseUrl: apiUrl,
      apiKey: connection.access_token,
      fetch: runtime.fetch,
    }).me.get()
  ).catch(() => undefined)
  const email = me?.user?.email
  printResult(
    ctx,
    { api_url: apiUrl, user: me?.user ?? null, replaced, config: path },
    () => [
      styled("green", "✓"),
      ` Signed in to ${apiUrl}`,
      ...(email ? [" as ", styled("bold", email)] : []),
      ".\n",
      styled("dim", `  Saved in ${homeRelative(runtime.env, path)}.`),
    ]
  )
  if (envVar(runtime.env, "NOHEAD_API_KEY") && !options.json)
    printNotice(
      ctx,
      "NOHEAD_API_KEY is set, so commands use it rather than this sign-in until you unset it."
    )
}
