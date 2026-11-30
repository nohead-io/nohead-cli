import { dirname, join } from "node:path"

import { savedKey, type ConfigFile } from "./config.ts"
import { envVar, origin, type GlobalOptions, type Runtime } from "./context.ts"
import { parseOwnFile, usageError } from "./input.ts"

/** The file `nohead link` writes: a folder's project, with no secret in it. */
export const LINK_FILE = "nohead.json"

/** The nearest nohead.json, read (or why it could not be). */
export interface LinkFile {
  path: string
  text?: string
  error?: string
}

/**
 * The nohead.json in the current directory or the nearest one above it, as
 * git finds .git. Read before any command runs, but only checked when a
 * command uses it, so a broken one never stops `health` or `--project`.
 */
export async function findLinkFile(
  runtime: Runtime
): Promise<LinkFile | undefined> {
  for (let dir = runtime.cwd(); ; dir = dirname(dir)) {
    const path = join(dir, LINK_FILE)
    try {
      return { path, text: await runtime.readFile(path) }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== "ENOENT" && code !== "ENOTDIR")
        return { path, error: (error as Error).message }
    }
    if (dirname(dir) === dir) return undefined
  }
}

/** The project a nohead.json links to. */
function linkedProject(link: LinkFile): string {
  if (link.error) throw usageError(`Cannot read ${link.path}: ${link.error}`)
  const { project } = parseOwnFile(link.path, link.text ?? "")
  if (typeof project !== "string" || !project)
    throw usageError(
      `${link.path} names no project; run \`nohead link <project>\` or delete it`
    )
  return project
}

/** Where the project in use comes from, as `whoami --json` says. */
export type ProjectSource =
  | "--project"
  | "NOHEAD_PROJECT"
  | "nohead.json"
  | "only_saved_key"
  | "NOHEAD_API_KEY"
  | "connection"

/** Where the project in use came from, for a person. */
export function describeSource({ source, linkFile }: ProjectChoice): string {
  switch (source) {
    case "nohead.json":
      return linkFile ?? source
    case "only_saved_key":
      return "the only saved key"
    case "connection":
      return "your only project"
    default:
      return source
  }
}

export interface ProjectChoice {
  source: ProjectSource
  /** Unset for NOHEAD_API_KEY's own project, which only the API knows. */
  project?: string
  /** The nohead.json the project came from. */
  linkFile?: string
}

/**
 * The project to work in, which for a saved key also chooses the key:
 * --project, then NOHEAD_PROJECT, then the nearest nohead.json, then the only
 * saved key (for `apiUrl` when one is given). NOHEAD_API_KEY brings its own
 * project, so a folder's nohead.json does not apply to it. Undefined when no
 * key is saved: not logged in.
 */
export function chooseProject({
  options,
  env,
  config,
  link,
  apiUrl,
  envApiKey,
}: {
  options: Pick<GlobalOptions, "project">
  env: Runtime["env"]
  /** Read only when nothing else chooses the project. */
  config: () => ConfigFile
  link?: LinkFile
  apiUrl?: string
  envApiKey?: string
}): ProjectChoice | undefined {
  if (options.project) return { source: "--project", project: options.project }
  const fromEnv = envVar(env, "NOHEAD_PROJECT")
  if (fromEnv) return { source: "NOHEAD_PROJECT", project: fromEnv }
  if (envApiKey) return { source: "NOHEAD_API_KEY" }
  if (link)
    return {
      source: "nohead.json",
      project: linkedProject(link),
      linkFile: link.path,
    }

  // Signed in with the browser: the project comes from the API, which
  // knows the ones the connection reaches.
  const { keys, connections } = config()
  const connected = Object.keys(connections).filter(
    (api) => !apiUrl || api === origin(apiUrl)
  )
  if (connected.length > 0) return { source: "connection" }
  const saved = Object.keys(keys).filter(
    (id) => !apiUrl || origin(keys[id].api_url) === origin(apiUrl)
  )
  if (saved.length === 1) return { source: "only_saved_key", project: saved[0] }
  if (saved.length === 0) {
    if (apiUrl && Object.keys(keys).length > 0)
      throw usageError(
        `No API key saved for ${apiUrl}; run \`nohead login\` to sign in to it, or set NOHEAD_API_KEY`
      )
    return undefined
  }
  const list = saved
    .map((id) => {
      const { name } = keys[id]
      return name ? `${id} (${name})` : id
    })
    .join(", ")
  throw usageError(
    `API keys are saved for several projects: ${list}; to choose one, pass --project, set NOHEAD_PROJECT, or run \`nohead link <project>\` in this folder`
  )
}

/** The saved key for a chosen project, or why there is none. */
export function savedKeyFor(config: ConfigFile, choice: ProjectChoice) {
  const key = choice.project ? savedKey(config, choice.project) : undefined
  if (key) return key
  const linked = choice.linkFile ? `, which ${choice.linkFile} links to` : ""
  throw usageError(
    `No API key saved for project ${choice.project}${linked}; run \`nohead login\` and choose that project, or set NOHEAD_API_KEY`
  )
}
