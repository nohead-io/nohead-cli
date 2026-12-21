import { Nohead, type RequestOptions } from "@nohead/sdk"

import {
  connectionFor,
  readConfig,
  savedConnection,
  savedKey,
  signedInToSeveralApis,
  writeConfig,
  type ConfigFile,
  type SavedKey,
} from "./config.ts"
import { refreshConnection, type SavedConnection } from "./oauth-login.ts"
import { authError, CliError, ExitCode, unwrap } from "./errors.ts"
import {
  chooseProject,
  savedKeyFor,
  type LinkFile,
  type ProjectChoice,
} from "./project.ts"
import { isObject, usageError } from "./input.ts"
import { VERSION } from "./version.ts"

export const DEFAULT_API_URL = "https://api.nohead.io"

export const origin = (url: string) => URL.parse(url)?.origin ?? url

/**
 * A request that names a collection by its slug: lowercase only, where an
 * ID (`col_01J9…`) has capitals.
 */
const bySlug = (url: string) =>
  /^\/v1\/collections\/[a-z][a-z0-9_-]*(?:\/|$)/.test(new URL(url).pathname)

/** An API URL without its trailing slashes, to append paths to. */
export function apiBase(url: string): string {
  return url.replace(/\/+$/, "")
}

/**
 * API keys travel over https, except to this machine or a development host
 * (localhost, *.localhost, *.test): anyone on the path could read them.
 */
export function requireSecureUrl(url: string) {
  const { protocol, hostname } = URL.parse(url) ?? {
    protocol: "",
    hostname: "",
  }
  const local =
    ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".test")
  if (protocol === "https:" || (protocol === "http:" && local)) return
  throw usageError(`Refusing to send credentials to ${url}: use https`)
}

/**
 * An environment variable's value, with an empty one counting as unset (as in
 * the SDKs): `NOHEAD_API_KEY=` in an .envrc must not hide the saved keys.
 */
export function envVar(
  env: Runtime["env"],
  name: `NOHEAD_${string}`
): string | undefined {
  return env[name] || undefined
}

/** Process boundary the CLI runs against, injectable for tests. */
export interface Runtime {
  stdout: (text: string) => void
  stderr: (text: string) => void
  env: Record<string, string | undefined>
  /** The current directory, where `nohead link` writes nohead.json. */
  cwd: () => string
  fetch: typeof globalThis.fetch
  readFile: (path: string) => Promise<string>
  readBinaryFile: (path: string) => Promise<Uint8Array>
  /**
   * Creates missing directories. `exclusive` fails with code EEXIST rather
   * than replace an existing file.
   */
  writeFile: (
    path: string,
    content: string | Uint8Array,
    options?: { exclusive?: boolean }
  ) => Promise<void>
  readStdin: () => Promise<string>
  /** Whether stdin is an interactive terminal (nothing piped in). */
  stdinIsTTY: boolean
  /** Whether stdout and stderr show colors (a color terminal, no NO_COLOR). */
  colors: { stdout: boolean; stderr: boolean }
  /** Writes a file only the current user can read, creating directories. */
  writePrivateFile: (path: string, content: string) => Promise<void>
  sleep: (ms: number) => Promise<void>
  /** The current time (injectable so relative times are testable). */
  now: () => Date
  /**
   * Opens an http(s) `url` in the default browser without waiting for it,
   * ignoring failures. False when there is no browser to open it in (an SSH
   * session, no display), so the person opens it themselves.
   */
  openUrl: (url: string) => boolean
  /**
   * Listens on a free port of 127.0.0.1 for the browser coming back from a
   * sign-in (`nohead login`) with `state`, sending the browser on to
   * `finishUrl` (with OAuth's error, if any); undefined when it can't
   * listen. `next` resolves with the query it came back with; another state
   * gets an error page, and it keeps waiting.
   */
  listenForCallback: (
    state: string,
    finishUrl: string
  ) => Promise<
    | {
        redirectUri: string
        next: (timeoutMs: number) => Promise<URLSearchParams>
        close: () => void
      }
    | undefined
  >
  /**
   * Reads a line typed at the terminal, after `prompt` on stderr; empty when
   * the input ends first.
   */
  readLine: (prompt: string) => Promise<string>
}

export interface GlobalOptions {
  json: boolean
  project?: string
  note?: string
  idempotencyKey?: string
}

export interface CommandContext {
  runtime: Runtime
  options: GlobalOptions
  /**
   * The API client. Reading it checks the credentials, so commands that make
   * no request never fail for want of a key.
   */
  readonly api: Nohead
  /**
   * The client for the project to work in (`projectId`), for operations on
   * the project: its collections, assets, webhooks, search and activity log.
   */
  project: () => Promise<Nohead>
  /** The client for public operations (`health`), without the API key. */
  readonly publicApi: Nohead
  /** The API's base URL. */
  baseUrl: string
  /** Where the credentials come from, for `whoami`. */
  credentials: string
  /**
   * The project to work in: --project, $NOHEAD_PROJECT, nohead.json, the
   * only saved key's, or NOHEAD_API_KEY's own.
   */
  projectId: () => Promise<string>
  /**
   * The project a browser sign-in's requests name, or undefined: with an API
   * key, which has only its own, and when none is chosen. A key derived for
   * Idempotency-Key needs it, as the sign-in's keys are shared by every
   * project it reaches.
   */
  projectInUse: () => Promise<string | undefined>
  /** Where the project comes from (chooseProject), for `whoami`. */
  projectChoice: () => ProjectChoice | undefined
  /**
   * The project whose saved key a command would use, whatever
   * NOHEAD_API_KEY says (`login`, `logout`).
   */
  savedProjectChoice: () => ProjectChoice | undefined
  /**
   * The saved keys, parsed on first use: a broken file stops only the
   * commands that need them.
   */
  config: () => ConfigFile
  /** The nearest nohead.json, unchecked. */
  link?: LinkFile
  /**
   * Options for mutations: the --note, recorded in history, and an
   * Idempotency-Key (--idempotency-key, or one the command derives; null:
   * one the SDK makes up for each request).
   */
  writeOptions: (idempotencyKey?: string | null) => RequestOptions
}

/**
 * The Idempotency-Key of request `n` of a command that sends several (a
 * chunk of `records bulk`, a file of `assets upload`): `<--idempotency-key>:<n>`,
 * so each request has its own key and a rerun sends the same ones. Without
 * the flag, null: the SDK makes one up for each request.
 */
export function requestKey(ctx: CommandContext, n: number): string | null {
  const key = ctx.options.idempotencyKey
  return key ? `${key}:${n}` : null
}

/**
 * An SDK client as the CLI uses it. The SDK retries what is safe to retry
 * (429 after Retry-After, network failures and 5xx with backoff; every write
 * carries an Idempotency-Key), and `notify` says so on stderr.
 */
export function createApi(options: {
  baseUrl: string
  apiKey: string
  fetch: typeof globalThis.fetch
  projectId?: string
  notify?: (message: string) => void
}): Nohead {
  const { notify = () => {}, ...client } = options
  const api = origin(options.baseUrl)
  return new Nohead({
    ...client,
    // The runtime's fetch takes a Request.
    fetch: (input, init) => options.fetch(new Request(input, init)),
    headers: { "Nohead-Client": `cli/${VERSION}` },
    // The SDK's per-attempt timeout (60 s) for API calls; it gives an
    // upload's transfer longer, by the file's size.
    maxRetries: 3,
    // They would go to stderr past the runtime, and into --json output.
    warnings: false,
    onRetry: ({ delay, status, url }) => {
      const service = origin(url) === api ? "the API" : "storage"
      notify(
        status === 429
          ? `Rate limited; retrying in ${Math.ceil(delay)}s\n`
          : status === undefined
            ? `Could not reach ${service}; retrying\n`
            : `${service === "the API" ? "API" : "Storage"} unavailable (HTTP ${status}); retrying\n`
      )
    },
  })
}

/**
 * Settings resolve flags first, then environment variables, then what is
 * saved: the key `nohead login` saved for the project chosen (chooseProject).
 */
export function createContext(
  runtime: Runtime,
  options: GlobalOptions,
  config: () => ConfigFile = () => ({ keys: {}, connections: {} }),
  link?: LinkFile
): CommandContext {
  const envApiKey = envVar(runtime.env, "NOHEAD_API_KEY")
  // Only for a local or test API: customers have only https://api.nohead.io.
  const apiUrl = envVar(runtime.env, "NOHEAD_API_URL")
  // Chosen now, so the API URL can follow the saved key, but only reported
  // when a command needs it: `health` works whatever is saved.
  const choose = (withEnvKey: boolean) =>
    chooseProject({
      options,
      env: runtime.env,
      config,
      link,
      apiUrl,
      envApiKey: withEnvKey ? envApiKey : undefined,
    })
  let choice: ProjectChoice | undefined
  let saved: SavedKey | undefined
  let choiceError: Error | undefined
  try {
    choice = choose(true)
  } catch (error) {
    choiceError = error as Error
  }
  try {
    if (!envApiKey && choice?.project)
      saved = savedKey(config(), choice.project)
  } catch {
    // A broken config file: commands that need the key say so.
  }
  const projectChoice = () => {
    if (choiceError) throw choiceError
    return choice
  }
  // The browser sign-in's connection, when no key of the project's is: for
  // NOHEAD_API_URL's API, or the only one signed in to.
  let connection: SavedConnection | undefined
  try {
    if (!envApiKey && !saved) connection = connectionFor(config(), apiUrl)
  } catch {
    // A broken config file: commands that need it say so.
  }
  const baseUrl =
    apiUrl ?? saved?.api_url ?? connection?.api_url ?? DEFAULT_API_URL
  const credentials = envApiKey
    ? "NOHEAD_API_KEY"
    : saved
      ? "saved key"
      : connection
        ? "browser sign-in"
        : "none"
  const fetch = runtime.fetch
  // With --json, stderr carries only the final error document.
  const notify = options.json ? () => {} : runtime.stderr
  // A connection's access token, refreshed (and saved) when it expires
  // within a minute: once per command at a time. Tokens another CLI saved
  // meanwhile are taken instead; two CLIs refreshing at once both get
  // tokens (the API lets a refresh be repeated until its answer is used).
  let current = connection
  let refreshing: Promise<SavedConnection> | undefined
  const expiring = (saved: SavedConnection) =>
    Date.parse(saved.expires_at) - runtime.now().getTime() < 60_000
  // Always from the saved tokens, never older ones: once another CLI's
  // answer is used, refreshing with what it replaced ends the connection.
  const refresh = async (stale: SavedConnection) => {
    const saved = savedConnection(await readConfig(runtime), stale.api_url)
    // Signed out meanwhile (nohead logout): never sign back in.
    if (!saved) throw authError("Signed out; run nohead login to sign in again")
    if (saved.refresh_token !== stale.refresh_token && !expiring(saved))
      return saved
    const fresh = await refreshConnection(runtime, saved)
    // Saved only over what it refreshed: a sign-in or sign-out meanwhile
    // stands (this command still uses its token).
    const latest = await readConfig(runtime)
    if (
      savedConnection(latest, fresh.api_url)?.refresh_token ===
      saved.refresh_token
    ) {
      latest.connections[origin(fresh.api_url)] = fresh
      await writeConfig(runtime, latest)
    }
    return fresh
  }
  const accessToken = async () => {
    if (!current) throw new Error("No connection")
    if (expiring(current)) {
      refreshing ??= refresh(current).finally(() => (refreshing = undefined))
      current = await refreshing
    }
    return current.access_token
  }
  // Requests to the API with a connection carry its current token. A
  // project client's name their project themselves (the SDK sends its
  // projectId as Nohead-Project); context.api's name the project in use,
  // when there is one, where collections resolve by slug. Others (an upload
  // to storage) carry neither.
  const connectionFetch =
    (nameProjectInUse: boolean): typeof globalThis.fetch =>
    async (input, init) => {
      const request = new Request(input, init)
      if (origin(request.url) !== origin(baseUrl)) return fetch(request)
      // The CLI's own refusal, as the API's answer the SDK reports: a
      // refused refresh as a 401 and a usage error as a 400, without
      // retrying; one that failed for now (an outage, a rate limit) as a
      // 503, which the SDK retries after a while. Unreachable: thrown.
      const answer = (error: unknown) => {
        if (!(error instanceof CliError) || error.exitCode === ExitCode.Network)
          throw error
        const { type, message } = error.body
        const status =
          type === "authentication_error"
            ? 401
            : error.exitCode === ExitCode.Usage
              ? 400
              : 503
        return Response.json({ error: { type, message } }, { status })
      }
      let token: string
      try {
        token = await accessToken()
      } catch (error) {
        return answer(error)
      }
      request.headers.set("Authorization", `Bearer ${token}`)
      if (nameProjectInUse) {
        try {
          request.headers.set("Nohead-Project", await projectId())
        } catch (error) {
          // A collection's slug resolves only in the project named: there,
          // which project is the command's question, never a 404.
          if (bySlug(request.url)) return answer(error)
        }
      }
      const response = await fetch(request)
      // Refused although unexpired (an expiring one is refreshed first): the
      // connection was revoked, and only a new sign-in brings it back.
      return response.status === 401 ? signInAgain(response) : response
    }

  const authenticatedKey = () => {
    if (envApiKey) {
      requireSecureUrl(baseUrl)
      return envApiKey
    }
    if (connection) {
      requireSecureUrl(baseUrl)
      return "connection" // replaced by connectionFetch
    }
    const chosen = projectChoice()
    // No key for the project, and connections to several APIs: which one?
    if (!saved && signedInToSeveralApis(config(), apiUrl))
      throw usageError(
        "Signed in to several APIs: set NOHEAD_API_URL to the one to use"
      )
    if (!chosen) {
      throw usageError(
        "Not logged in: run `nohead login`, or set NOHEAD_API_KEY"
      )
    }
    const key = savedKeyFor(config(), chosen)
    // A saved key only goes to the API it was saved for: a NOHEAD_API_URL
    // from some project's .envrc must not receive it.
    if (origin(key.api_url) !== origin(baseUrl)) {
      throw usageError(
        `The API key saved for project ${chosen.project} is for ${key.api_url}, not ${baseUrl}; set NOHEAD_API_KEY to use another API`
      )
    }
    requireSecureUrl(baseUrl)
    return key.api_key
  }

  let api: Nohead | undefined
  let publicApi: Nohead | undefined
  let projectApi: Promise<Nohead> | undefined
  let project: Promise<string> | undefined
  const projectId = () =>
    (project ??= (async () => {
      const chosen = projectChoice()?.project
      if (chosen) return chosen

      // A connection's only project, if it reaches one. Not through
      // context.api, whose requests name the project in use: this one.
      if (connection) {
        const { data: projects } = await unwrap(
          createApi({
            baseUrl,
            apiKey: authenticatedKey(),
            fetch: connectionFetch(false),
            notify,
          }).projects.list({ limit: 2 })
        )
        if (projects.length === 1) return projects[0].id
        throw usageError(
          projects.length === 0
            ? "The sign-in reaches no projects: run `nohead login` and choose one"
            : "You can reach several projects: pass --project, set NOHEAD_PROJECT, or run `nohead link <project>` in this folder"
        )
      }

      // NOHEAD_API_KEY's own project (or not logged in, which context.api
      // reports).
      const me = await unwrap(context.api.me.get())
      if (!me.api_key) {
        throw usageError(
          "Pass --project (or set NOHEAD_PROJECT) when not using a project API key"
        )
      }
      return me.api_key.project_id
    })())

  const writeOptions = (
    idempotencyKey: string | null | undefined = options.idempotencyKey
  ): RequestOptions => ({
    ...(options.note ? { changeNote: options.note } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  })

  const context: CommandContext = {
    runtime,
    options,
    get api() {
      return (api ??= createApi({
        baseUrl,
        apiKey: authenticatedKey(),
        fetch: connection ? connectionFetch(true) : fetch,
        notify,
      }))
    },
    project: () =>
      (projectApi ??= projectId().then((id) =>
        createApi({
          baseUrl,
          apiKey: authenticatedKey(),
          fetch: connection ? connectionFetch(false) : fetch,
          notify,
          projectId: id,
        })
      )),
    // The SDK always sends a key: health gets a placeholder, never the real
    // one, which might be going over http.
    get publicApi() {
      return (publicApi ??= createApi({
        baseUrl,
        apiKey: "none",
        fetch,
        notify,
      }))
    },
    baseUrl,
    credentials,
    projectId,
    projectInUse: async () => {
      if (!connection) return undefined
      try {
        return await projectId()
      } catch (error) {
        // Several, and none chosen. An outage is the command's to report.
        if (error instanceof CliError && error.exitCode === ExitCode.Usage)
          return undefined
        throw error
      }
    },
    projectChoice,
    savedProjectChoice: () => choose(false),
    config,
    link,
    writeOptions,
  }
  return context
}

/**
 * A connection's 401, its message saying what to do: the API's words name
 * no command. Anything but the API's error envelope is left as it is.
 */
async function signInAgain(response: Response): Promise<Response> {
  const body: unknown = await response
    .clone()
    .json()
    .catch(() => undefined)
  if (!isObject(body) || !isObject(body.error)) return response
  const { message } = body.error
  if (typeof message !== "string") return response
  const headers = new Headers(response.headers)
  headers.delete("Content-Length")
  headers.delete("Content-Encoding")
  return Response.json(
    {
      ...body,
      error: { ...body.error, message: `${message}; run nohead login again` },
    },
    { status: response.status, statusText: response.statusText, headers }
  )
}
