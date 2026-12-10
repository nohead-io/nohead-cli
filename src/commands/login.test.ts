import { createHash } from "node:crypto"

import { describe, expect, it, onTestFinished, vi } from "vitest"

import { run } from "../cli.ts"
import { ExitCode } from "../errors.ts"
import { contractResponse } from "../test/contract.ts"
import { ME, PROJECT_ID } from "../test/fixtures.ts"
import { testRuntime, withoutWaiting, type Handler } from "../test/runtime.ts"

// The OAuth server's endpoints are outside the /v1 contract, so their stubs
// are plain JSON responses in the shapes the API answers with.
const HOME = "/home/ada"
const CONFIG = "/home/ada/.config/nohead/config.json"
const API = "http://api.test"
const LOOPBACK = "http://127.0.0.1:53682/callback"

const USER_ME = {
  object: "principal" as const,
  type: "user" as const,
  api_key: null,
  user: {
    id: "usr_01J9ZQ3F8X5W2K7M4N6P0R1S2U",
    email: "ada@example.test",
    name: "Ada",
    staff: false,
  },
}

const tokens = () =>
  Response.json({
    access_token: "access-1",
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: "refresh-1",
    scope: "records:read",
    created_at: 0,
  })

/** A sign-in left waiting for its code at `api`, until `expiresAt`. */
const waitingLogin = (api: string, expiresAt: string) => ({
  api_url: api,
  code_verifier: "v",
  redirect_uri: `${api}/oauth/cli/code`,
  expires_at: expiresAt,
})

/**
 * `nohead login` at a terminal against a stubbed OAuth server. With
 * `back`, a browser opens and comes back to the loopback port with that
 * query (`state` filled in from the opened page unless given); without it,
 * no browser opens here and `pasted` is typed in.
 */
function browserLogin({
  back,
  pasted = "",
  token = tokens,
  files = {},
}: {
  back?: Record<string, string>
  pasted?: string
  token?: Handler
  files?: Record<string, string>
}) {
  const t = testRuntime({
    env: { HOME, NOHEAD_API_URL: API },
    files,
    routes: {
      "POST /oauth/token": token,
      "GET /v1/me": () => contractResponse("me_get", USER_ME),
    },
  })
  t.runtime.stdinIsTTY = true
  let opened: URL | undefined
  t.runtime.openUrl = vi.fn((url: string) => {
    opened = new URL(url)
    return back !== undefined
  })
  const close = vi.fn()
  let finish: string | undefined
  t.runtime.listenForCallback = async (_, finishUrl) => {
    finish = finishUrl
    return {
      redirectUri: LOOPBACK,
      next: async () =>
        new URLSearchParams({
          state: opened?.searchParams.get("state") ?? "",
          ...back,
        }),
      close,
    }
  }
  t.runtime.readLine = vi.fn(async () => pasted)
  const tokenForm = async () =>
    new URLSearchParams(
      await t.requests
        .find((request) => new URL(request.url).pathname === "/oauth/token")!
        .clone()
        .text()
    )
  return {
    ...t,
    opened: () => opened,
    finish: () => finish,
    close,
    tokenForm,
    config: () => JSON.parse(t.text(CONFIG)),
  }
}

describe("login in the browser", () => {
  it("opens the sign-in page, takes the code back on this machine and saves the connection", async () => {
    const t = browserLogin({ back: { code: "the-code" } })

    await t.ok(["login"])

    const page = t.opened()!
    expect(`${page.origin}${page.pathname}`).toBe(`${API}/oauth/authorize`)
    expect(Object.fromEntries(page.searchParams)).toMatchObject({
      client_id: "https://nohead.io/cli",
      redirect_uri: LOOPBACK,
      response_type: "code",
      code_challenge_method: "S256",
      resource: API,
    })
    expect(page.searchParams.get("scope")).toContain("schema:write")
    const form = await t.tokenForm()
    expect(Object.fromEntries(form)).toMatchObject({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: LOOPBACK,
      client_id: "https://nohead.io/cli",
      resource: API,
    })
    // The verifier is the one the page's challenge was made from.
    expect(
      createHash("sha256")
        .update(form.get("code_verifier")!)
        .digest("base64url")
    ).toBe(page.searchParams.get("code_challenge"))
    expect(t.finish()).toBe(`${API}/oauth/cli/finish`)
    expect(t.close).toHaveBeenCalled()
    expect(t.config().connections).toEqual({
      [API]: {
        api_url: API,
        access_token: "access-1",
        refresh_token: "refresh-1",
        expires_at: "2026-09-27T13:00:00.000Z",
      },
    })
    expect(t.out()).toBe(
      `✓ Signed in to ${API} as ada@example.test.\n  Saved in ~/.config/nohead/config.json.\n`
    )
  })

  it("asks for the code where no browser opens, sending the page through the API", async () => {
    const t = browserLogin({ pasted: " pasted-code \n" })

    await t.ok(["login"])

    expect(t.err()).toContain(`${API}/oauth/authorize?`)
    expect(t.err()).toContain(encodeURIComponent(`${API}/oauth/cli/code`))
    expect(Object.fromEntries(await t.tokenForm())).toMatchObject({
      code: "pasted-code",
      redirect_uri: `${API}/oauth/cli/code`,
    })
    expect(t.close).toHaveBeenCalled()
  })

  // A coding agent with no browser or terminal: the person allows it on
  // the page, and the agent finishes with the code it shows.
  it("leaves the sign-in waiting where there's no terminal, and finishes it with --code", async () => {
    const t = browserLogin({})
    t.runtime.stdinIsTTY = false

    await t.ok(["login"])
    expect(t.err()).toContain(
      "then, within a minute, run: nohead login --code <the code it shows>"
    )
    const waiting = t.config().pending[API]
    expect(waiting).toMatchObject({
      api_url: API,
      redirect_uri: `${API}/oauth/cli/code`,
    })
    expect(t.runtime.readLine).not.toHaveBeenCalled()

    await t.ok(["login", "--code", "shown-code"])

    expect(Object.fromEntries(await t.tokenForm())).toMatchObject({
      code: "shown-code",
      code_verifier: waiting.code_verifier,
      redirect_uri: `${API}/oauth/cli/code`,
    })
    expect(t.config().pending).toBeUndefined()
    expect(t.config().connections[API]).toMatchObject({
      access_token: "access-1",
    })
  })

  it.each([
    ["nothing is waiting", {}, "No sign-in is waiting for a code"],
    [
      "the sign-in expired",
      { [API]: waitingLogin(API, "2026-09-27T11:59:00.000Z") },
      "That sign-in has expired",
    ],
  ])("refuses --code when %s", async (_, pending, message) => {
    const t = browserLogin({
      files: {
        [CONFIG]: JSON.stringify({ keys: {}, connections: {}, pending }),
      },
    })

    expect(await run(["login", "--code", "c"], t.runtime)).not.toBe(
      ExitCode.Success
    )

    expect(t.err()).toContain(message)
  })

  it("says so when the browser doesn't come back in time", async () => {
    const t = browserLogin({ back: { code: "c" } })
    const listen = t.runtime.listenForCallback
    t.runtime.listenForCallback = async (state, finishUrl) => {
      const callback = (await listen(state, finishUrl))!
      return { ...callback, next: () => Promise.reject(new Error("timed out")) }
    }

    expect(await run(["login"], t.runtime)).toBe(ExitCode.ApiError)

    expect(t.err()).toContain("didn’t come back in 10 minutes")
  })

  it("keeps the other APIs' connections and the projects' keys, and says when it replaced one", async () => {
    const key = { api_url: API, api_key: "nohead_sk_other" }
    const other = {
      api_url: "https://elsewhere.test",
      access_token: "a",
      refresh_token: "r",
      expires_at: "2026-09-27T13:00:00.000Z",
    }
    const t = browserLogin({
      back: { code: "c" },
      files: {
        [CONFIG]: JSON.stringify({
          keys: { prj_other: key },
          connections: { "https://elsewhere.test": other, [API]: other },
        }),
      },
    })

    await t.ok(["--json", "login"])

    expect(t.json()).toMatchObject({
      api_url: API,
      replaced: true,
      user: { email: "ada@example.test" },
    })
    expect(t.config().keys).toEqual({ prj_other: key })
    expect(Object.keys(t.config().connections)).toEqual([
      "https://elsewhere.test",
      API,
    ])
  })

  it.each([
    [{ error: "access_denied" }, "Sign-in was denied in the browser"],
    [{ error: "server_error" }, "Couldn’t sign in (server_error)"],
  ])("stops when the browser comes back with %o", async (back, message) => {
    const t = browserLogin({ back })

    expect(await run(["login"], t.runtime)).toBe(ExitCode.ApiError)

    expect(t.err()).toContain(message)
    expect(t.written[CONFIG]).toBeUndefined()
  })

  // The server's words for a refused code say nothing about what to do.
  it.each([
    [
      "invalid_grant",
      "The provided authorization grant is invalid, expired, revoked, does not match the redirection URI used in the authorization request, or was issued to another client.",
      "the code was wrong or expired; run nohead login again",
    ],
    [
      "invalid_target",
      "Name the resource: https://api.nohead.io",
      "Name the resource: https://api.nohead.io",
    ],
  ])(
    "says what to do when the server refuses the code with %s",
    async (error, description, message) => {
      const t = browserLogin({
        back: { code: "c" },
        token: () =>
          Response.json(
            { error, error_description: description },
            { status: 400 }
          ),
      })

      expect(await run(["login"], t.runtime)).toBe(ExitCode.ApiError)

      expect(t.err()).toContain(message)
    }
  )

  it("forgets sign-ins left waiting once they expired", async () => {
    const t = browserLogin({
      files: {
        [CONFIG]: JSON.stringify({
          keys: {},
          connections: {},
          pending: {
            "https://elsewhere.test": waitingLogin(
              "https://elsewhere.test",
              "2000-01-01T00:00:00.000Z"
            ),
          },
        }),
      },
    })
    t.runtime.stdinIsTTY = false

    await t.ok(["login"])

    expect(Object.keys(t.config().pending)).toEqual([API])
  })

  // The code is spent once exchanged: the tokens are the sign-in.
  it("saves the connection even when saying who signed in fails", async () => {
    const t = browserLogin({ back: { code: "c" } })
    t.runtime.fetch = (async (request: Request) =>
      new URL(request.url).pathname === "/v1/me"
        ? Response.json({}, { status: 500 })
        : tokens()) as typeof t.runtime.fetch

    await withoutWaiting(() => t.ok(["login"]))

    expect(t.config().connections[API]).toMatchObject({
      access_token: "access-1",
    })
  })

  it("reports an API that can't be reached with exit code 3", async () => {
    const t = browserLogin({
      back: { code: "c" },
      token: () => {
        throw new TypeError("fetch failed")
      },
    })

    expect(await run(["login"], t.runtime)).toBe(ExitCode.Network)
  })

  it("never signs in to an API over plain http", async () => {
    const t = browserLogin({ back: { code: "c" } })
    t.runtime.env.NOHEAD_API_URL = "http://api.example.com"

    expect(await run(["login"], t.runtime)).toBe(ExitCode.Usage)

    expect(t.opened()).toBeUndefined()
  })
})

describe("login with a piped key", () => {
  it("checks and saves the key next to other projects' keys, without the browser", async () => {
    const other = { api_url: "http://api.test", api_key: "nohead_sk_other" }
    const t = testRuntime({
      env: { HOME, NOHEAD_API_URL: "http://api.test" },
      files: { [CONFIG]: JSON.stringify({ keys: { prj_other: other } }) },
      stdin: "nohead_sk_test0000000_secret\n",
      routes: { "GET /v1/me": () => contractResponse("me_get", ME) },
    })
    t.runtime.openUrl = () => {
      throw new Error("a piped key needs no browser")
    }

    await t.ok(["--json", "login"])

    expect(t.requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/v1/me",
    ])
    expect(t.requests[0].headers.get("Authorization")).toBe(
      "Bearer nohead_sk_test0000000_secret"
    )
    expect(t.err()).toBe("")
    expect(t.json()).toEqual({
      api_url: "http://api.test",
      project_id: PROJECT_ID,
      api_key: { id: ME.api_key.id, name: "ci" },
      replaced: false,
      config: CONFIG,
    })
    expect(JSON.parse(t.text(CONFIG)).keys).toEqual({
      prj_other: other,
      [PROJECT_ID]: {
        api_url: "http://api.test",
        api_key: "nohead_sk_test0000000_secret",
        name: "ci",
      },
    })
  })

  // A pipe left open (ssh without -t) never ends, so the read never does.
  it("says what it waits for when nothing arrives on stdin for a second", async () => {
    const t = testRuntime({
      env: { HOME, NOHEAD_API_URL: "http://api.test" },
      routes: { "GET /v1/me": () => contractResponse("me_get", ME) },
    })
    const { promise, resolve } = Promise.withResolvers<string>()
    t.runtime.readStdin = () => promise
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    onTestFinished(() => void vi.useRealTimers())

    const login = run(["login"], t.runtime)
    await vi.advanceTimersByTimeAsync(999)
    expect(t.err()).toBe("")
    await vi.advanceTimersByTimeAsync(1)
    expect(t.err()).toBe(
      "Waiting for an API key on stdin… (close it, or run in a terminal, to sign in with the browser)\n"
    )

    // It goes on reading: a key that arrives later is saved.
    resolve("nohead_sk_test0000000_secret\n")
    expect(await login).toBe(ExitCode.Success)
    expect(JSON.parse(t.text(CONFIG)).keys[PROJECT_ID].api_key).toBe(
      "nohead_sk_test0000000_secret"
    )
  })

  it("says nothing more when the key arrives within a second", async () => {
    const t = testRuntime({
      env: { HOME, NOHEAD_API_URL: "http://api.test" },
      routes: { "GET /v1/me": () => contractResponse("me_get", ME) },
    })
    const { promise, resolve } = Promise.withResolvers<string>()
    t.runtime.readStdin = () => promise
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    onTestFinished(() => void vi.useRealTimers())

    const login = run(["login"], t.runtime)
    await vi.advanceTimersByTimeAsync(500)
    resolve("nohead_sk_test0000000_secret\n")
    expect(await login).toBe(ExitCode.Success)
    await vi.advanceTimersByTimeAsync(1000)
    expect(t.err()).toBe("")
  })

  it("refuses a key that is not a project API key", async () => {
    const t = testRuntime({
      env: { HOME },
      stdin: "nohead_sk_user\n",
      routes: {
        "GET /v1/me": () =>
          contractResponse("me_get", {
            object: "principal",
            type: "user",
            user: {
              id: "usr_1",
              email: "ada@example.com",
              name: "Ada",
              staff: false,
            },
            api_key: null,
          }),
      },
    })

    expect(await run(["login"], t.runtime)).toBe(ExitCode.Usage)
    expect(t.err()).toContain("That is not a project API key")
    expect(t.written).toEqual({})
  })

  // The saved key would be ignored, which would be a surprise.
  it("says NOHEAD_API_KEY wins over the key it saves", async () => {
    const t = testRuntime({
      env: { HOME, NOHEAD_API_KEY: "nohead_sk_env" },
      stdin: "nohead_sk_new\n",
      routes: { "GET /v1/me": () => contractResponse("me_get", ME) },
    })

    await t.ok(["login"])
    expect(t.requests[0].headers.get("Authorization")).toBe(
      "Bearer nohead_sk_new"
    )
    expect(t.err()).toContain(
      "NOHEAD_API_KEY is set, so commands use it rather than the saved key"
    )
  })

  it("refuses an empty pipe (an unset variable) instead of waiting for a browser", async () => {
    const t = testRuntime({ env: { HOME }, stdin: "\n", routes: {} })
    expect(await run(["login"], t.runtime)).toBe(ExitCode.Usage)
    expect(t.err()).toContain("No API key given on stdin")
    expect(t.requests).toHaveLength(0)
  })

  it("refuses to wait for a browser sign-in in CI", async () => {
    const t = testRuntime({ env: { HOME, CI: "true" }, stdin: "", routes: {} })
    expect(await run(["login"], t.runtime)).toBe(ExitCode.Usage)
    expect(t.err()).toContain("in CI, set NOHEAD_API_KEY")
    expect(t.requests).toHaveLength(0)
  })
})
