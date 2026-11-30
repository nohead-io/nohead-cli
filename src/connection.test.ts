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
