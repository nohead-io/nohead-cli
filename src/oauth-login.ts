// Signing in with the browser (`nohead login` with no key piped in), as an
// OAuth client: the person approves a connection in the web app (the
// projects and what the CLI may do), and the CLI gets an access token and a
// refresh token for it. The authorization code comes back to a port on this
// machine; where no browser opens here (an SSH session), it comes back to a
// page that shows it: pasted at a terminal, or with no terminal (a coding
// agent) given to `nohead login --code`, which finishes the sign-in this
// left waiting. PKCE binds the code to this CLI either way.
//
// These endpoints are the OAuth server's, outside the /v1 API, so the SDK
// does not call them: requests go through the runtime's fetch.

import { createHash, randomBytes } from "node:crypto"

import { ConnectionError } from "@nohead/sdk"

import type { CommandContext, Runtime } from "./context.ts"
import { CliError, cliError, ExitCode } from "./errors.ts"
import { isObject } from "./input.ts"
import { printNotice } from "./output.ts"
import { VERSION } from "./version.ts"

/** The CLI's client ID: an app built into the API. */
export const CLIENT_ID = "https://nohead.io/cli"

/** Everything the CLI does: content, and the schema (`schema push`). */
const SCOPES =
  "records:read records:write schema:read schema:write assets:read assets:write search:read"

/** How long the browser has to come back to this machine. */
const CALLBACK_WAIT_MS = 10 * 60 * 1000

/** A connection (`nohead login`), for the API it was made with. */
export interface SavedConnection {
  api_url: string
  access_token: string
  refresh_token: string
  /** When the access token expires (ISO 8601); refreshed a minute before. */
  expires_at: string
}

/**
 * A sign-in left waiting for its code (`nohead login --code`), for the API
 * it was started with: what the token request needs besides the code.
 */
export interface PendingLogin {
  api_url: string
  code_verifier: string
  redirect_uri: string
  /** As long as the page's request lives. */
  expires_at: string
}

/** How long a sign-in waits for its code. */
const PENDING_FOR_MS = 10 * 60 * 1000

const base64url = (bytes: Buffer) => bytes.toString("base64url")

/**
 * An OAuth refusal, in the CLI's error shape: `fallback` for a refused code
 * or refresh token (the server's words for it say nothing about what to
 * do), the server's description for anything else.
 */
function refused(body: unknown, fallback: string): CliError {
  const { error, error_description } = isObject(body) ? body : {}
  return new CliError(ExitCode.ApiError, {
    type: "authentication_error",
    message:
      error !== "invalid_grant" &&
      typeof error_description === "string" &&
      error_description
        ? error_description
        : typeof error === "string" && error !== "invalid_grant"
          ? `${fallback} (${error})`
          : fallback,
  })
}

/** A form POST to the OAuth server; its JSON, or an error. */
async function post(
  runtime: Runtime,
  url: string,
  form: Record<string, string>,
  failure: string
): Promise<Record<string, unknown>> {
  let response: Response
  let body: unknown
  try {
    response = await runtime.fetch(
      new Request(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "Nohead-Client": `cli/${VERSION}`,
        },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(30_000),
      })
    )
    body = await response.json().catch(() => undefined)
  } catch (cause) {
    throw cliError(new ConnectionError(`Could not reach ${url}`, { cause }))
  }
  // An OAuth error is a 400 or 401 with JSON; anything else (an outage, a
  // rate limit, a proxy's page) says nothing about the sign-in.
  if (!isObject(body) || response.status >= 402)
    throw new CliError(ExitCode.ApiError, {
      type: "api_error",
      message: `${url} answered ${response.status}; try again`,
    })
  if (!response.ok) throw refused(body, failure)
  return body
}

/** The tokens a token response holds, saved for `apiUrl`. */
function connection(
  runtime: Runtime,
  apiUrl: string,
  body: Record<string, unknown>
): SavedConnection {
  const { access_token, refresh_token, expires_in } = body
  if (
    typeof access_token !== "string" ||
    typeof refresh_token !== "string" ||
    typeof expires_in !== "number"
  )
    throw refused(body, "The API's answer held no tokens")
  return {
    api_url: apiUrl,
    access_token,
    refresh_token,
    expires_at: new Date(
      runtime.now().getTime() + expires_in * 1000
    ).toISOString(),
  }
}

/**
 * Signs in with the browser: the connection, or with no browser here and
 * no terminal, the sign-in left waiting for its code. The page goes to
 * stderr even with --json: without it nobody can approve.
 */
export async function oauthLogin(
  ctx: CommandContext,
  apiUrl: string
): Promise<SavedConnection | PendingLogin> {
  const { runtime } = ctx
  const say = (message: string) => printNotice(ctx, message)
  const base = apiUrl.replace(/\/+$/, "")
  const verifier = base64url(randomBytes(32))
  const state = base64url(randomBytes(16))
  const authorizeUrl = (redirectUri: string) =>
    `${base}/oauth/authorize?${new URLSearchParams({
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: SCOPES,
      state,
      code_challenge: base64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      resource: base,
    }).toString()}`

  // The code back on this machine, when a browser opens here.
  const callback = await runtime.listenForCallback(state)
  let code: string
  let redirectUri: string
  const page = callback && authorizeUrl(callback.redirectUri)
  if (callback && page && runtime.openUrl(page)) {
    redirectUri = callback.redirectUri
    say(`Opening ${page}`)
    say("Waiting for you to choose Allow (Ctrl-C to stop)…")
    let back: URLSearchParams
    try {
      back = await callback.next(CALLBACK_WAIT_MS)
    } catch {
      throw refused(
        {},
        "The browser didn’t come back in 10 minutes; run nohead login again"
      )
    } finally {
      callback.close()
    }
    const error = back.get("error")
    if (error === "access_denied")
      throw refused({}, "Sign-in was denied in the browser")
    if (error || !back.get("code"))
      throw refused({ error: error ?? "no_code" }, "Couldn’t sign in")
    code = back.get("code") ?? ""
  } else {
    callback?.close()
    // No browser here: the page shows the code, which only this CLI can use.
    redirectUri = `${base}/oauth/cli/code`
    const page = authorizeUrl(redirectUri)
    if (!runtime.stdinIsTTY) {
      say(
        `Open ${page} in a browser and choose Allow; then, within a minute, run: nohead login --code <the code it shows>`
      )
      return {
        api_url: apiUrl,
        code_verifier: verifier,
        redirect_uri: redirectUri,
        expires_at: new Date(
          runtime.now().getTime() + PENDING_FOR_MS
        ).toISOString(),
      }
    }
    say(`Open ${page} in a browser, choose Allow, then paste the code here.`)
    code = (await runtime.readLine("Code: ")).trim()
    if (!code) throw refused({}, "No code given; run nohead login again")
  }
  return exchange(runtime, apiUrl, {
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  })
}

/** Finishes a sign-in left waiting (`nohead login --code`). */
export async function finishLogin(
  runtime: Runtime,
  pending: PendingLogin,
  code: string
): Promise<SavedConnection> {
  if (Date.parse(pending.expires_at) <= runtime.now().getTime())
    throw refused({}, "That sign-in has expired; run nohead login again")
  return exchange(runtime, pending.api_url, {
    code: code.trim(),
    code_verifier: pending.code_verifier,
    redirect_uri: pending.redirect_uri,
  })
}

/** The code for tokens (with its PKCE verifier). */
async function exchange(
  runtime: Runtime,
  apiUrl: string,
  {
    code,
    code_verifier,
    redirect_uri,
  }: { code: string; code_verifier: string; redirect_uri: string }
): Promise<SavedConnection> {
  const base = apiUrl.replace(/\/+$/, "")

  const tokens = await post(
    runtime,
    `${base}/oauth/token`,
    {
      grant_type: "authorization_code",
      code,
      code_verifier,
      redirect_uri,
      client_id: CLIENT_ID,
      resource: base,
    },
    "Couldn’t sign in: the code was wrong or expired; run nohead login again"
  )
  return connection(runtime, apiUrl, tokens)
}

/** New tokens for a connection (its refresh token is used up). */
export async function refreshConnection(
  runtime: Runtime,
  saved: SavedConnection
): Promise<SavedConnection> {
  const base = saved.api_url.replace(/\/+$/, "")
  const tokens = await post(
    runtime,
    `${base}/oauth/token`,
    {
      grant_type: "refresh_token",
      refresh_token: saved.refresh_token,
      client_id: CLIENT_ID,
      resource: base,
    },
    "The sign-in ended (revoked, or unused for 90 days); run nohead login again"
  )
  return connection(runtime, saved.api_url, tokens)
}

/** Ends a connection on the server; a failure leaves it to expire. */
export async function revokeConnection(
  runtime: Runtime,
  saved: SavedConnection
): Promise<boolean> {
  const base = saved.api_url.replace(/\/+$/, "")
  try {
    await post(
      runtime,
      `${base}/oauth/revoke`,
      { token: saved.refresh_token, client_id: CLIENT_ID },
      "Couldn’t revoke the sign-in"
    )
    return true
  } catch {
    return false
  }
}
