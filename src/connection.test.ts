import { describe, expect, it } from "vitest"

import { run } from "./cli.ts"
import { ExitCode } from "./errors.ts"
import { contractResponse } from "./test/contract.ts"
import {
  asset,
  collection,
  COLLECTION_ID,
  PROJECT_ID,
  record,
} from "./test/fixtures.ts"
import { testRuntime, withoutWaiting, type Handler } from "./test/runtime.ts"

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

function signedIn(
  routes: Record<string, Handler>,
  {
    expiresIn = 3_600_000,
    files = {},
    env = {},
  }: {
    expiresIn?: number
    files?: Record<string, string | Uint8Array>
    env?: Record<string, string>
  } = {}
) {
  return testRuntime({
    env: { HOME, ...env },
    files: {
      [CONFIG]: JSON.stringify({
        keys: {},
        connections: { [API]: saved(expiresIn) },
      }),
      ...files,
    },
    routes,
  })
}

const listCollections = () =>
  contractResponse("collections_list", page([collection()]))

describe("a connection", () => {
  // Collections by slug, everywhere (records list takes one): every
  // request names the project in use, not only the project's own.
  it.each([
    [
      "the project's own",
      `GET /v1/projects/${PROJECT_ID}/collections`,
      listCollections,
      ["collections", "list"],
    ],
    [
      "a collection's by slug",
      "GET /v1/collections/posts/records",
      () => contractResponse("records_list", page([])),
      ["records", "list", "posts"],
    ],
  ])(
    "sends its token and the project in use on %s request",
    async (_, route, handler, command) => {
      const t = signedIn({ [route]: handler })

      await t.ok(["--project", PROJECT_ID, ...command])

      expect(t.requests[0].headers.get("Authorization")).toBe("Bearer access-1")
      expect(t.requests[0].headers.get("Nohead-Project")).toBe(PROJECT_ID)
    }
  )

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

  // A slug resolves only in a named project; an ID anywhere.
  const severalProjects = () =>
    contractResponse(
      "projects_list",
      page([project(PROJECT_ID), project("prj_01J9ZQ3F8X5W2K7M4N6P0R1S2V")])
    )

  it.each(["posts", "col_archive"])(
    "asks which project before naming a collection by slug (%s), when it reaches several",
    async (slug) => {
      const t = signedIn({ "GET /v1/projects": severalProjects })

      expect(await run(["records", "list", slug], t.runtime)).not.toBe(
        ExitCode.Success
      )

      expect(t.err()).toContain("You can reach several projects")
      expect(
        t.requests.map((request) => new URL(request.url).pathname)
      ).toEqual(["/v1/projects"])
    }
  )

  it("names a collection by ID without a project, when it reaches several", async () => {
    const t = signedIn({
      "GET /v1/projects": severalProjects,
      [`GET /v1/collections/${COLLECTION_ID}/records`]: () =>
        contractResponse("records_list", page([])),
    })

    await t.ok(["records", "list", COLLECTION_ID])

    expect(t.requests.at(-1)?.headers.get("Nohead-Project")).toBeNull()
  })

  // The connection's idempotency keys are shared by its projects: the same
  // ones for the same file would answer with the first project's records.
  it.each([
    ["records import", ["records", "import", "posts", "in.jsonl"]],
    ["import", ["import", "out"]],
  ])("derives other keys for each project on %s", async (_, command) => {
    const exported = record("rec_01J9ZQ3F8X5W2K7M4N6P0R1S2A", { title: "A" })
    const create: Handler = () =>
      contractResponse("records_create", exported, { status: 201 })
    const keys = async (id: string) => {
      const t = signedIn(
        {
          [`GET /v1/projects/${id}/collections`]: listCollections,
          "POST /v1/collections/posts/records": create,
          [`POST /v1/collections/${COLLECTION_ID}/records`]: create,
        },
        {
          files: {
            "in.jsonl": JSON.stringify({ title: "A" }),
            "out/manifest.json": JSON.stringify({
              format: "nohead-export",
              version: 1,
              project_id: "prj_01J9ZQ3F8X5W2K7M4N6P0R1OLD",
              collections: [{ slug: "posts", records: 1 }],
            }),
            "out/schema.yaml":
              "collections:\n  posts:\n    name: Posts\n    fields:\n      title:\n        name: title\n        type: text\n        required: true\n",
            "out/records/posts.jsonl": JSON.stringify(exported),
          },
        }
      )
      await t.ok(["--project", id, ...command])
      return t.requests
        .filter((request) => request.method === "POST")
        .map((request) => request.headers.get("Idempotency-Key"))
    }

    const first = await keys(PROJECT_ID)
    expect(first).toEqual([expect.stringMatching(/^import-/)])
    expect(await keys(PROJECT_ID)).toEqual(first)
    expect(await keys("prj_01J9ZQ3F8X5W2K7M4N6P0R1S2V")).not.toEqual(first)
  })

  // So a rerun that names the project skips what the first run did.
  it("derives the same keys for a collection's ID, whatever project is named", async () => {
    const keys = async (...options: string[]) => {
      const t = signedIn(
        {
          "GET /v1/projects": severalProjects,
          [`POST /v1/collections/${COLLECTION_ID}/records`]: () =>
            contractResponse(
              "records_create",
              record("rec_01J9ZQ3F8X5W2K7M4N6P0R1S2A", { title: "A" }),
              { status: 201 }
            ),
        },
        { files: { "in.jsonl": JSON.stringify({ title: "A" }) } }
      )
      await t.ok([...options, "records", "import", COLLECTION_ID, "in.jsonl"])
      return t.requests.at(-1)?.headers.get("Idempotency-Key")
    }

    const unnamed = await keys()
    expect(unnamed).toMatch(/^import-/)
    expect(await keys("--project", PROJECT_ID)).toBe(unnamed)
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
      { expiresIn: 30_000 }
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

  it("takes the tokens another CLI saved meanwhile, instead of refreshing", async () => {
    const t = signedIn(
      { [`GET /v1/projects/${PROJECT_ID}/collections`]: listCollections },
      { expiresIn: 30_000 }
    )
    const readFile = t.runtime.readFile
    let reads = 0
    t.runtime.readFile = async (path) => {
      // The first read is the command's own; by the next, another CLI has
      // saved what it got.
      if (path === CONFIG && reads++ > 0)
        return JSON.stringify({
          keys: {},
          connections: {
            [API]: {
              ...saved(3_600_000),
              access_token: "access-2",
              refresh_token: "refresh-2",
            },
          },
        })
      return readFile(path)
    }

    await t.ok(["--project", PROJECT_ID, "collections", "list"])

    expect(t.requests.map((request) => new URL(request.url).pathname)).toEqual([
      `/v1/projects/${PROJECT_ID}/collections`,
    ])
    expect(t.requests[0].headers.get("Authorization")).toBe("Bearer access-2")
  })

  // Another CLI's answer was used, so the tokens it replaced are spent.
  it("refreshes from the tokens saved since, never the ones they replaced", async () => {
    const t = signedIn(
      {
        "POST /oauth/token": () =>
          Response.json({
            access_token: "access-3",
            refresh_token: "refresh-3",
            expires_in: 3600,
            token_type: "Bearer",
          }),
        [`GET /v1/projects/${PROJECT_ID}/collections`]: listCollections,
      },
      { expiresIn: 30_000 }
    )
    const readFile = t.runtime.readFile
    let reads = 0
    t.runtime.readFile = async (path) => {
      if (path === CONFIG && reads++ > 0)
        return JSON.stringify({
          keys: {},
          connections: {
            [API]: { ...saved(30_000), refresh_token: "refresh-2" },
          },
        })
      return readFile(path)
    }

    await t.ok(["--project", PROJECT_ID, "collections", "list"])

    expect(
      new URLSearchParams(await t.requests[0].clone().text()).get(
        "refresh_token"
      )
    ).toBe("refresh-2")
  })

  it("never signs back in when signed out meanwhile", async () => {
    const t = signedIn({}, { expiresIn: 30_000 })
    const readFile = t.runtime.readFile
    let reads = 0
    t.runtime.readFile = async (path) =>
      path === CONFIG && reads++ > 0
        ? JSON.stringify({ keys: {}, connections: {} })
        : readFile(path)

    expect(
      await run(["--project", PROJECT_ID, "collections", "list"], t.runtime)
    ).toBe(ExitCode.ApiError)

    expect(t.err()).toContain("Signed out")
    expect(t.requests).toHaveLength(0)
    expect(t.written[CONFIG]).toBeUndefined()
  })

  it.each([
    ["a sign-out", {}],
    [
      "a new sign-in",
      { [API]: { ...saved(3_600_000), refresh_token: "refresh-9" } },
    ],
  ])(
    "never saves its refresh over %s made while it refreshed",
    async (_, connections) => {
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
        { expiresIn: 30_000 }
      )
      const readFile = t.runtime.readFile
      let reads = 0
      // The read after the refresh finds what was saved meanwhile.
      t.runtime.readFile = async (path) =>
        path === CONFIG && reads++ > 1
          ? JSON.stringify({ keys: {}, connections })
          : readFile(path)

      await t.ok(["--project", PROJECT_ID, "collections", "list"])

      expect(t.written[CONFIG]).toBeUndefined()
    }
  )

  it("refreshes again on a retry after a refresh that couldn't reach the API", async () => {
    let attempts = 0
    const t = signedIn(
      {
        "POST /oauth/token": () => {
          if (attempts++ === 0) throw new TypeError("fetch failed")
          return Response.json({
            access_token: "access-2",
            refresh_token: "refresh-2",
            expires_in: 3600,
            token_type: "Bearer",
          })
        },
        [`GET /v1/projects/${PROJECT_ID}/collections`]: listCollections,
      },
      { expiresIn: 30_000 }
    )

    await withoutWaiting(() =>
      t.ok(["--project", PROJECT_ID, "collections", "list"])
    )

    expect(attempts).toBe(2)
  })

  // Its own message, once: not wrapped again by the project's lookup or
  // the SDK.
  it.each([
    ["before finding the project", ["--json", "collections", "list"]],
    [
      "in a request",
      ["--json", "--project", PROJECT_ID, "collections", "list"],
    ],
  ])(
    "says once that it couldn't reach the API when the refresh %s can't",
    async (_, command) => {
      const t = signedIn(
        {
          "POST /oauth/token": () => {
            throw new TypeError("fetch failed")
          },
        },
        { expiresIn: 30_000 }
      )

      expect(await withoutWaiting(() => run(command, t.runtime))).toBe(
        ExitCode.Network
      )

      expect(JSON.parse(t.err()).error.message).toBe(
        "Could not reach the API: fetch failed"
      )
    }
  )

  it("says to sign in again when the refresh is refused", async () => {
    const t = signedIn(
      {
        "POST /oauth/token": () =>
          Response.json(
            {
              error: "invalid_grant",
              error_description:
                "The provided authorization grant is invalid, expired, revoked, does not match the redirection URI used in the authorization request, or was issued to another client.",
            },
            { status: 400 }
          ),
      },
      { expiresIn: 30_000 }
    )

    expect(
      await run(["--project", PROJECT_ID, "collections", "list"], t.runtime)
    ).toBe(ExitCode.ApiError)

    expect(t.err()).toContain("run nohead login again")
    expect(t.err()).not.toContain("authorization grant")
  })

  // A revoked connection's token is refused before it expires. An API
  // key's 401 is the key's to fix, which signing in doesn't.
  it.each([
    ["a connection's", {}, true],
    ["an API key's", { NOHEAD_API_KEY: "nohead_sk_test0000000_secret" }, false],
  ])("says to sign in again on %s 401", async (_, env, hint) => {
    const t = signedIn(
      {
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_list",
            {
              error: {
                type: "authentication_error",
                message: "Invalid, revoked or expired token",
                request_id: "req_1",
              },
            },
            { status: 401 }
          ),
      },
      { env }
    )

    expect(
      await run(
        ["--json", "--project", PROJECT_ID, "collections", "list"],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)

    const { error } = JSON.parse(t.err())
    expect(error).toMatchObject({
      type: "authentication_error",
      request_id: "req_1",
    })
    expect(error.message.includes("run nohead login again")).toBe(hint)
  })

  // An outage or a rate limit says nothing about the sign-in.
  it.each([
    [503, Response.json({ error: "server_error" }, { status: 503 })],
    [429, new Response("Slow down", { status: 429 })],
  ])("says to try again when the refresh gets a %i", async (status, answer) => {
    const t = signedIn(
      { "POST /oauth/token": () => answer.clone() },
      { expiresIn: 30_000 }
    )

    expect(
      await withoutWaiting(() =>
        run(["--project", PROJECT_ID, "collections", "list"], t.runtime)
      )
    ).toBe(ExitCode.ApiError)

    expect(t.err()).toContain(`answered ${status}; try again`)
    expect(t.err()).not.toContain("nohead login")
    // Retried after a while, as the SDK does with an outage.
    expect(
      t.requests.filter((request) => request.url.endsWith("/oauth/token"))
        .length
    ).toBeGreaterThan(1)
  })

  it("sends an upload to storage without its token or project", async () => {
    const pending = {
      ...asset("pending"),
      upload: {
        method: "PUT",
        url: "https://storage.test/bucket/key?X-Amz-Signature=x",
        headers: { "Content-Type": "image/png" },
        expires_at: new Date(NOW + 15 * 60_000).toISOString(),
      },
    }
    const t = signedIn(
      {
        [`POST /v1/projects/${PROJECT_ID}/assets`]: () =>
          contractResponse("assets_upload", pending, { status: 201 }),
        [`GET /v1/assets/${asset().id}`]: () =>
          contractResponse("assets_get", asset("pending")),
        "PUT /bucket/key": () => new Response(null, { status: 200 }),
        [`POST /v1/assets/${asset().id}/complete`]: () =>
          contractResponse("assets_complete", asset("ready")),
      },
      { files: { "cover.png": new Uint8Array([1, 2, 3]) } }
    )

    await t.ok(["--project", PROJECT_ID, "assets", "upload", "cover.png"])

    const put = t.requests.find((request) => request.method === "PUT")!
    expect(put.headers.get("Authorization")).toBeNull()
    expect(put.headers.get("Nohead-Project")).toBeNull()
  })

  it("says to sign in again when it reaches no projects", async () => {
    const t = signedIn({
      "GET /v1/projects": () => contractResponse("projects_list", page([])),
    })

    expect(await run(["collections", "list"], t.runtime)).toBe(ExitCode.Usage)

    expect(t.err()).toContain("The sign-in reaches no projects")
  })

  it("says whoami's credentials come from the browser sign-in", async () => {
    const whoami = () =>
      signedIn({
        "GET /v1/projects": () =>
          contractResponse("projects_list", page([project(PROJECT_ID)])),
        "GET /v1/me": () =>
          contractResponse("me_get", {
            object: "principal",
            type: "user",
            api_key: null,
            user: {
              id: "usr_01J9ZQ3F8X5W2K7M4N6P0R1S2U",
              email: "ada@example.test",
              name: "Ada",
              staff: false,
            },
          }),
      })
    const t = whoami()
    const json = whoami()

    await t.ok(["whoami"])
    await json.ok(["--json", "whoami"])

    expect(t.out()).toMatch(/^from: +browser sign-in$/m)
    expect(json.json()).toMatchObject({ credentials: "browser sign-in" })
  })

  it.each([
    [
      ["--project", PROJECT_ID, "collections", "list"],
      "Signed in to several APIs: set NOHEAD_API_URL to the one to use",
    ],
    [
      ["logout"],
      "Signed in to several APIs: set NOHEAD_API_URL to the one to sign out of",
    ],
  ])(
    "asks which API when signed in to several, and none is named: %j",
    async (command, message) => {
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

      expect(await run(command, t.runtime)).toBe(ExitCode.Usage)

      expect(t.err()).toContain(message)
    }
  )

  // As commands choose: the project's key over the connection.
  it("forgets the project's key, never the connection to another API", async () => {
    const t = signedIn(
      {},
      {
        files: {
          [CONFIG]: JSON.stringify({
            keys: {
              [PROJECT_ID]: {
                api_key: "nohead_sk_x",
                api_url: "https://api.example.com",
              },
            },
            connections: { [API]: saved(3_600_000) },
          }),
        },
      }
    )

    await t.ok(["--project", PROJECT_ID, "logout"])

    expect(t.requests).toHaveLength(0)
    expect(JSON.parse(t.text(CONFIG))).toEqual({
      keys: {},
      connections: { [API]: saved(3_600_000) },
    })
  })

  it("signs out of the connection even when nohead.json can't be read", async () => {
    const t = signedIn(
      { "POST /oauth/revoke": () => Response.json({}) },
      { files: { "/work/nohead.json": "{" } }
    )

    await t.ok(["logout"])

    expect(JSON.parse(t.text(CONFIG)).connections).toEqual({})
  })

  it("signs out even with NOHEAD_API_KEY set", async () => {
    const t = signedIn(
      { "POST /oauth/revoke": () => Response.json({}) },
      { env: { NOHEAD_API_KEY: "nohead_sk_test0000000_secret" } }
    )

    await t.ok(["logout"])

    expect(JSON.parse(t.text(CONFIG)).connections).toEqual({})
  })

  it("signs out without undoing what was saved while it revoked", async () => {
    const t = signedIn({
      "POST /oauth/revoke": async () => {
        // Meanwhile another command saves a key.
        const config = JSON.parse(await t.runtime.readFile(CONFIG))
        config.keys[PROJECT_ID] = { api_key: "nohead_sk_x", api_url: API }
        await t.runtime.writePrivateFile(CONFIG, JSON.stringify(config))
        return Response.json({})
      },
    })

    await t.ok(["logout"])

    expect(JSON.parse(t.text(CONFIG))).toMatchObject({
      connections: {},
      keys: { [PROJECT_ID]: { api_key: "nohead_sk_x" } },
    })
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
