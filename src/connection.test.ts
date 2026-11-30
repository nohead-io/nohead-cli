import { describe, expect, it } from "vitest"

import { run } from "./cli.ts"
import { ExitCode } from "./errors.ts"
import { contractResponse } from "./test/contract.ts"
import { collection, PROJECT_ID } from "./test/fixtures.ts"
import { testRuntime, type Handler } from "./test/runtime.ts"

// Commands with the browser sign-in's connection (`nohead login`): its token,
// refreshed when it expires, the project it works in, and signing out.
const HOME = "/home/ada"
const CONFIG = "/home/ada/.config/nohead/config.json"
const API = "http://api.test"
const NOW = Date.parse("2026-09-27T12:00:00.000Z")

const saved = (expiresIn: number) => ({
  api_url: API,
  access_token: "access-1",
  refresh_token: "refresh-1",
  expires_at: new Date(NOW + expiresIn).toISOString(),
})

const page = <T>(data: T[]) => ({
  data,
  meta: { next_cursor: null, has_more: false },
})

const project = (id: string) => ({
  id,
  object: "project",
  organization_id: "org_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
  name: "Blog",
  slug: "blog",
  deleted_at: null,
  purge_after: null,
  created_at: "2026-09-27T12:00:00.000Z",
  updated_at: "2026-09-27T12:00:00.000Z",
})

function signedIn(routes: Record<string, Handler>, expiresIn = 3_600_000) {
  return testRuntime({
    env: { HOME },
    files: {
      [CONFIG]: JSON.stringify({
        keys: {},
        connections: { [API]: saved(expiresIn) },
      }),
    },
    routes,
  })
}

const listCollections = () =>
  contractResponse("collections_list", page([collection()]))

describe("a connection", () => {
  it("sends its token, and the project a command works in", async () => {
    const t = signedIn({
      [`GET /v1/projects/${PROJECT_ID}/collections`]: listCollections,
    })

    await t.ok(["--project", PROJECT_ID, "collections", "list"])

    expect(t.requests[0].headers.get("Authorization")).toBe("Bearer access-1")
    expect(t.requests[0].headers.get("Nohead-Project")).toBe(PROJECT_ID)
  })

  // Collections by slug, everywhere: records list takes one.
  it("names the project in use on every request, not only the project's own", async () => {
    const t = signedIn({
      "GET /v1/collections/posts/records": () =>
        contractResponse("records_list", page([])),
    })

    await t.ok(["--project", PROJECT_ID, "records", "list", "posts"])

    expect(t.requests[0].headers.get("Nohead-Project")).toBe(PROJECT_ID)
  })

  it("works in its only project when none is chosen", async () => {
    const t = signedIn({
      "GET /v1/projects": () =>
        contractResponse("projects_list", page([project(PROJECT_ID)])),
      [`GET /v1/projects/${PROJECT_ID}/collections`]: listCollections,
    })

    await t.ok(["collections", "list"])

    expect(t.requests.map((request) => new URL(request.url).pathname)).toEqual([
      "/v1/projects",
      `/v1/projects/${PROJECT_ID}/collections`,
    ])
  })

  it("asks which project when it reaches several", async () => {
    const t = signedIn({
      "GET /v1/projects": () =>
        contractResponse(
          "projects_list",
          page([project(PROJECT_ID), project("prj_01J9ZQ3F8X5W2K7M4N6P0R1S2V")])
        ),
    })

    expect(await run(["collections", "list"], t.runtime)).toBe(ExitCode.Usage)

    expect(t.err()).toContain("You can reach several projects")
  })

  it("refreshes its token a minute before it expires, once, and saves the new one", async () => {
    const t = signedIn(
      {
        "POST /oauth/token": () =>
          Response.json({
            access_token: "access-2",
            refresh_token: "refresh-2",
            expires_in: 3600,
            token_type: "Bearer",
          }),
        [`GET /v1/projects/${PROJECT_ID}/collections`]: listCollections,
      },
      30_000
    )

    await t.ok(["--project", PROJECT_ID, "collections", "list"])

    const [refresh, list] = t.requests
    expect(
      Object.fromEntries(new URLSearchParams(await refresh.clone().text()))
    ).toEqual({
      grant_type: "refresh_token",
      refresh_token: "refresh-1",
      client_id: "https://nohead.io/cli",
      resource: API,
    })
    expect(list.headers.get("Authorization")).toBe("Bearer access-2")
    expect(JSON.parse(t.text(CONFIG)).connections[API]).toMatchObject({
      access_token: "access-2",
      refresh_token: "refresh-2",
    })
  })

  // A refresh token works once: a second CLI refreshing it too would end
  // the connection.
  it("takes the tokens another CLI is refreshing, waiting for its lock", async () => {
    const t = signedIn(
      { [`GET /v1/projects/${PROJECT_ID}/collections`]: listCollections },
      30_000
    )
    const lock = `${CONFIG}.lock`
    t.runtime.writeFile = async (path) => {
      if (path === lock)
        throw Object.assign(new Error("EEXIST"), { code: "EEXIST" })
    }
    const sleep = t.runtime.sleep
    t.runtime.sleep = async (ms) => {
      // Meanwhile the other CLI saves what it got.
      await t.runtime.writePrivateFile(
        CONFIG,
        JSON.stringify({
          keys: {},
          connections: {
            [API]: {
              ...saved(3_600_000),
              access_token: "access-2",
              refresh_token: "refresh-2",
            },
          },
        })
      )
      return sleep(ms)
    }

    await t.ok(["--project", PROJECT_ID, "collections", "list"])

    expect(t.requests.map((request) => new URL(request.url).pathname)).toEqual([
      `/v1/projects/${PROJECT_ID}/collections`,
    ])
    expect(t.requests[0].headers.get("Authorization")).toBe("Bearer access-2")
  })

  it("refreshes past a lock a stopped CLI left behind, and leaves none", async () => {
    const t = signedIn(
      {
        "POST /oauth/token": () =>
          Response.json({
            access_token: "access-2",
            refresh_token: "refresh-2",
            expires_in: 3600,
            token_type: "Bearer",
          }),
        [`GET /v1/projects/${PROJECT_ID}/collections`]: listCollections,
      },
      30_000
    )
    const lock = `${CONFIG}.lock`
    let held = true
    const writeFile = t.runtime.writeFile
    t.runtime.writeFile = async (path, content, options) => {
      if (path === lock && held)
        throw Object.assign(new Error("EEXIST"), { code: "EEXIST" })
      return writeFile(path, content, options)
    }
    const removeFile = t.runtime.removeFile
    t.runtime.removeFile = async (path) => {
      if (path === lock) held = false
      return removeFile(path)
    }

    await t.ok(["--project", PROJECT_ID, "collections", "list"])

    expect(t.requests[1].headers.get("Authorization")).toBe("Bearer access-2")
    expect(t.written[lock]).toBeUndefined()
  })

  it("says to sign in again when the refresh is refused", async () => {
    const t = signedIn(
      {
        "POST /oauth/token": () =>
          Response.json({ error: "invalid_grant" }, { status: 400 }),
      },
      30_000
    )

    expect(
      await run(["--project", PROJECT_ID, "collections", "list"], t.runtime)
    ).toBe(ExitCode.ApiError)

    expect(t.err()).toContain("run nohead login again")
  })

  it("asks which API when signed in to several, and none is named", async () => {
    const t = testRuntime({
      env: { HOME },
      files: {
        [CONFIG]: JSON.stringify({
          keys: {},
          connections: {
            [API]: saved(3_600_000),
            "https://other.test": saved(3_600_000),
          },
        }),
      },
    })

    expect(
      await run(["--project", PROJECT_ID, "collections", "list"], t.runtime)
    ).toBe(ExitCode.Usage)

    expect(t.err()).toContain("Signed in to several APIs: set NOHEAD_API_URL")
  })

  it("signs out even with NOHEAD_API_KEY set", async () => {
    const t = testRuntime({
      env: { HOME, NOHEAD_API_KEY: "nohead_sk_test0000000_secret" },
      files: {
        [CONFIG]: JSON.stringify({
          keys: {},
          connections: { [API]: saved(3_600_000) },
        }),
      },
      routes: { "POST /oauth/revoke": () => Response.json({}) },
    })

    await t.ok(["logout"])

    expect(JSON.parse(t.text(CONFIG)).connections).toEqual({})
  })

  it("asks which API to sign out of when signed in to several", async () => {
    const t = testRuntime({
      env: { HOME },
      files: {
        [CONFIG]: JSON.stringify({
          keys: {},
          connections: {
            [API]: saved(3_600_000),
            "https://other.test": saved(3_600_000),
          },
        }),
      },
    })

    expect(await run(["logout"], t.runtime)).toBe(ExitCode.Usage)

    expect(t.err()).toContain("set NOHEAD_API_URL to the one to sign out of")
  })

  it("signs out: revokes it and forgets it", async () => {
    const t = signedIn({ "POST /oauth/revoke": () => Response.json({}) })

    await t.ok(["logout"])

    expect(
      Object.fromEntries(
        new URLSearchParams(await t.requests[0].clone().text())
      )
    ).toEqual({
      token: "refresh-1",
      client_id: "https://nohead.io/cli",
    })
    expect(JSON.parse(t.text(CONFIG)).connections).toEqual({})
    expect(t.out()).toBe(`Signed out of ${API}.\n`)
  })
})
