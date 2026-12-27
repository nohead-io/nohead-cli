import { describe, expect, it } from "vitest"

import type { Field } from "@nohead/sdk"

import { run } from "../cli.ts"
import { ExitCode } from "../errors.ts"
import { contractResponse } from "../test/contract.ts"
import {
  ME,
  NOW,
  PROJECT_ID,
  REC_A,
  REC_B,
  asset,
  collection,
  COLLECTION_ID,
  DRF_A,
  draft,
  field,
  migration,
  migrationPreview,
  record,
  revision,
} from "../test/fixtures.ts"
import {
  fakeTimeouts,
  raw,
  testRuntime,
  withoutWaiting,
  type Handler,
} from "../test/runtime.ts"
import { fromYaml, toYaml } from "../schema/format.ts"

const page = <T>(data: T[], next_cursor: string | null = null) => ({
  data,
  meta: { next_cursor, has_more: next_cursor !== null },
})
const me = () => contractResponse("me_get", ME)
/** The API refusing an operation the key may not do. */
const refused = (operation: string, message: string) =>
  contractResponse(
    operation,
    { error: { type: "authorization_error", message, request_id: "req_1" } },
    { status: 403 }
  )
/** The API's answer for a record without a schedule. */
const notScheduled = () =>
  contractResponse("records_get_schedule", {
    object: "schedule",
    record_id: REC_A,
    publish_at: null,
    unpublish_at: null,
    last_error: null,
  })
const body = async (request: Request) => JSON.parse(await request.text())
/** An export's manifest.json, as `export` writes it, with `overrides`. */
const exportManifest = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: "nohead-export",
    version: 1,
    exported_at: NOW,
    api_url: "http://api.test",
    project_id: PROJECT_ID,
    include_history: false,
    include_deleted: false,
    collections: [],
    ...overrides,
  })
const validation = (message: string, field: string, code: string) => ({
  error: {
    type: "validation_error",
    message,
    request_id: "req_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    details: [{ field, code, message: code }],
  },
})

describe("credentials and project", () => {
  it("shows the API key in use", async () => {
    const t = testRuntime({ routes: { "GET /v1/me": me } })

    await t.ok(["whoami"])
    expect(t.out()).toContain(`project: ${PROJECT_ID}`)
    expect(t.out()).toContain("scopes:  records:read")
  })

  it("explains a missing API key as a usage error", async () => {
    const t = testRuntime({ env: { NOHEAD_API_URL: "http://api.test" } })

    expect(await run(["records", "get", REC_A], t.runtime)).toBe(ExitCode.Usage)
    expect(t.err()).toContain("Not logged in: run `nohead login`")
    expect(t.requests).toHaveLength(0)
  })
})

describe("collections", () => {
  it("lists collections as a table", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([collection()])),
      },
    })

    await t.ok(["collections", "list"])
    expect(t.out()).toMatch(/SLUG\s+NAME\s+FIELDS\s+SCHEMA\s+ID/)
    expect(t.out()).toMatch(/posts\s+Posts\s+1\s+v2/)
  })

  it("creates a collection with attribution headers", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`POST /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_create",
            collection({ slug: "blog-posts", name: "Blog Posts" }),
            { status: 201 }
          ),
      },
    })

    await t.ok(["--note", "New model", "collections", "create", "blog-posts"])
    const create = t.requests[1]
    expect(await body(create)).toEqual({
      slug: "blog-posts",
      name: "Blog Posts",
    })
    expect(create.headers.get("Nohead-Client")).toMatch(/^cli\//)
    // Percent-encoded (UTF-8), so a note in any language fits in a header.
    expect(create.headers.get("Nohead-Change-Note")).toBe("New%20model")
    expect(create.headers.get("Authorization")).toBe(
      "Bearer nohead_sk_test0000000_secret"
    )
  })

  it("creates a collection included in public search", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`POST /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_create",
            collection({ public_search: true }),
            { status: 201 }
          ),
      },
    })

    await t.ok(["collections", "create", "posts", "--public-search"])
    expect(await body(t.requests[1])).toEqual({
      slug: "posts",
      name: "Posts",
      public_search: true,
    })
  })

  it("deletes a collection with --yes, saying how to restore it", async () => {
    const t = testRuntime({
      routes: {
        "DELETE /v1/collections/posts": () =>
          contractResponse(
            "collections_delete",
            collection({ deleted_at: NOW, purge_after: NOW })
          ),
      },
    })
    await t.ok(["collections", "delete", "posts", "--yes"])
    expect(t.out()).toContain("Restore it with: nohead collections restore")
  })
})

describe("fields", () => {
  it("adds a field with a derived API key, dashed type names and a relation target, its related fields by key", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/authors": () =>
          contractResponse(
            "collections_get",
            collection({
              id: "col_01J9ZQ3F8X5W2K7M4N6P0AUTHR",
              slug: "authors",
            })
          ),
        "POST /v1/collections/posts/fields": () =>
          contractResponse(
            "fields_create",
            field({
              key: "lead_author",
              type: "relation",
              configuration: {
                target_collection_id: "col_01J9ZQ3F8X5W2K7M4N6P0AUTHR",
              },
            }),
            { status: 201 }
          ),
      },
    })

    await t.ok([
      "fields",
      "add",
      "posts",
      "Lead Author",
      "--type",
      "relation",
      "--target",
      "authors",
      "--required",
      "--searchable",
      "title",
      "--returned",
      "title",
    ])
    const authorTitle = collection().fields[0].id
    expect(await body(t.requests[1])).toEqual({
      name: "Lead Author",
      key: "lead_author",
      type: "relation",
      required: true,
      multiple: false,
      configuration: {
        target_collection_id: "col_01J9ZQ3F8X5W2K7M4N6P0AUTHR",
        search: { searchable: [authorTitle], returned: [authorTitle] },
      },
    })

    const rich = testRuntime({
      routes: {
        "POST /v1/collections/posts/fields": () =>
          contractResponse(
            "fields_create",
            field({ key: "body", type: "rich_text" }),
            { status: 201 }
          ),
      },
    })
    await rich.ok(["fields", "add", "posts", "body", "--type", "rich-text"])
    expect((await body(rich.requests[0])).type).toBe("rich_text")
  })

  it("updates a field by API key, sending only the options that change", async () => {
    const title = field({
      key: "title",
      configuration: { description: "Shown in lists" },
    })
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/fields": () =>
          contractResponse("fields_list", page([title])),
        [`PATCH /v1/fields/${title.id}`]: () =>
          contractResponse("fields_update", { ...title, name: "Headline" }),
      },
    })

    await t.ok([
      "fields",
      "update",
      "posts",
      "title",
      "--name",
      "Headline",
      "--max-length",
      "80",
      "--required",
    ])
    expect(await body(t.requests[1])).toEqual({
      name: "Headline",
      required: true,
      // The API keeps the description: it merges the change onto the options.
      configuration: { max_length: 80 },
    })
  })

  it.each<{ field: Field; flags: string[]; configuration: object }>([
    {
      field: field({ key: "title" }),
      flags: ["--min-length", "3", "--no-returned"],
      configuration: { min_length: 3, search: { returned: false } },
    },
    {
      field: field({ key: "cover", type: "asset" }),
      flags: [
        "--accepted-types",
        "image/*, application/pdf",
        "--returned",
        "image_url,alt",
      ],
      // An asset's parts, as they are.
      configuration: {
        accepted_types: ["image/*", "application/pdf"],
        search: { returned: ["image_url", "alt"] },
      },
    },
    {
      field: field({
        key: "cover",
        type: "asset",
        configuration: { search: { returned: ["alt"] } },
      }),
      flags: ["--returned"],
      configuration: { search: { returned: true } },
    },
    {
      // The field's own target collection resolves the key.
      field: field({
        key: "author",
        type: "relation",
        configuration: {
          target_collection_id: "col_01J9ZQ3F8X5W2K7M4N6P0AUTHR",
        },
      }),
      flags: ["--searchable", "title"],
      configuration: { search: { searchable: [collection().fields[0].id] } },
    },
    {
      field: field({
        key: "category",
        type: "enum",
        configuration: {
          options: ["news"],
          search: { filterable: true, returned: false },
        },
      }),
      flags: [
        "--options",
        "news, reviews",
        "--searchable",
        "--no-filterable",
        "--sortable",
      ],
      // Only the settings given: the API merges them, keeping `returned`.
      configuration: {
        options: ["news", "reviews"],
        search: { searchable: true, filterable: false, sortable: true },
      },
    },
  ])(
    "updates field options ($field.type): $flags",
    async ({ field: updated, flags, configuration }) => {
      const t = testRuntime({
        routes: {
          "GET /v1/collections/posts/fields": () =>
            contractResponse("fields_list", page([updated])),
          "GET /v1/collections/col_01J9ZQ3F8X5W2K7M4N6P0AUTHR": () =>
            contractResponse(
              "collections_get",
              collection({
                id: "col_01J9ZQ3F8X5W2K7M4N6P0AUTHR",
                slug: "authors",
              })
            ),
          [`PATCH /v1/fields/${updated.id}`]: () =>
            contractResponse("fields_update", updated),
        },
      })

      await t.ok(["fields", "update", "posts", updated.key, ...flags])
      expect(await body(t.requests.at(-1)!)).toEqual({ configuration })
    }
  )

  it("refuses a related field the target collection doesn't have", async () => {
    const author = field({
      key: "author",
      type: "relation",
      configuration: { target_collection_id: "col_01J9ZQ3F8X5W2K7M4N6P0AUTHR" },
    })
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/fields": () =>
          contractResponse("fields_list", page([author])),
        "GET /v1/collections/col_01J9ZQ3F8X5W2K7M4N6P0AUTHR": () =>
          contractResponse(
            "collections_get",
            collection({
              id: "col_01J9ZQ3F8X5W2K7M4N6P0AUTHR",
              slug: "authors",
            })
          ),
      },
    })

    expect(
      await run(
        ["fields", "update", "posts", "author", "--searchable", "nope"],
        t.runtime
      )
    ).toBe(ExitCode.Usage)
    expect(t.err()).toContain(
      "Field author: search.searchable lists nope, which isn't a field of authors"
    )
    expect(t.requests.map((r) => r.method)).toEqual(["GET", "GET"])
  })

  it("turns a format on with its own lengths, and off with --no-format", async () => {
    const handle = field({
      key: "handle",
      configuration: { max_length: 40 },
    })
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/fields": () =>
          contractResponse("fields_list", page([handle])),
        [`PATCH /v1/fields/${handle.id}`]: () =>
          contractResponse("fields_update", handle),
      },
    })

    await t.ok(["fields", "update", "posts", "handle", "--format", "email"])
    // A format sets its own lengths: the old one is removed (null).
    expect(await body(t.requests[1])).toEqual({
      configuration: { format: "email", max_length: null },
    })

    const email = {
      ...handle,
      configuration: { format: "email", unique: true },
    }
    const u = testRuntime({
      routes: {
        "GET /v1/collections/posts/fields": () =>
          contractResponse("fields_list", page([email])),
        [`PATCH /v1/fields/${handle.id}`]: () =>
          contractResponse("fields_update", handle),
      },
    })
    await u.ok(["fields", "update", "posts", "handle", "--no-format"])
    // unique stays: only the format is removed.
    expect(await body(u.requests[1])).toEqual({
      configuration: { format: null },
    })
  })

  it("adds a date field with a time zone, and removes its time reading days in a chosen zone", async () => {
    const starts = field({
      key: "starts",
      type: "date",
      configuration: {
        include_time: true,
        time_zone: "Europe/Copenhagen",
        description: "Doors open",
      },
    })
    const t = testRuntime({
      routes: {
        "POST /v1/collections/events/fields": () =>
          contractResponse("fields_create", starts, { status: 201 }),
        "GET /v1/collections/events/fields": () =>
          contractResponse("fields_list", page([starts])),
        [`POST /v1/collections/${starts.collection_id}/migrations`]: () =>
          contractResponse(
            "migrations_create",
            migrationPreview({
              field_id: starts.id,
              from: { type: "date", configuration: starts.configuration },
              to: { configuration: { description: "Doors open" } },
              records: { total: 1, converted: 1 },
            })
          ),
      },
    })

    await t.ok([
      "fields",
      "add",
      "events",
      "Starts",
      "--type",
      "date",
      "--include-time",
      "--time-zone",
      "Europe/Copenhagen",
    ])
    expect(await body(t.requests[0])).toEqual({
      name: "Starts",
      key: "starts",
      type: "date",
      required: false,
      multiple: false,
      configuration: { include_time: true, time_zone: "Europe/Copenhagen" },
    })

    await t.ok([
      "fields",
      "migrate",
      "events",
      "starts",
      "--no-include-time",
      "--days-in",
      "America/New_York",
      "--dry-run",
    ])
    expect(await body(t.requests[2])).toEqual({
      field_id: starts.id,
      // The description stays: only the time and its zone are removed.
      configuration: { include_time: null, time_zone: null },
      time_zone: "America/New_York",
      on_invalid: "fail",
    })
  })

  it("adds a unique slug field", async () => {
    const slug = field({
      key: "slug",
      type: "text",
      configuration: { format: "slug", unique: true },
    })
    const t = testRuntime({
      routes: {
        "POST /v1/collections/posts/fields": () =>
          contractResponse("fields_create", slug, { status: 201 }),
      },
    })

    await t.ok([
      "fields",
      "add",
      "posts",
      "Slug",
      "--type",
      "text",
      "--format",
      "slug",
      "--unique",
    ])
    expect(await body(t.requests[0])).toEqual({
      name: "Slug",
      key: "slug",
      type: "text",
      required: false,
      multiple: false,
      configuration: { format: "slug", unique: true },
    })
  })

  it("restores deleted fields by API key", async () => {
    const legacy = field({
      key: "legacy",
      deleted_at: NOW,
      purge_after: NOW,
    })
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/fields": () =>
          contractResponse("fields_list", page([legacy])),
        [`POST /v1/fields/${legacy.id}/restore`]: () =>
          contractResponse("fields_restore", {
            ...legacy,
            deleted_at: null,
            purge_after: null,
          }),
      },
    })

    await t.ok(["fields", "restore", "posts", "legacy"])
    expect(new URL(t.requests[0].url).searchParams.get("filter[deleted]")).toBe(
      "true"
    )
    expect(t.requests[1].url).toContain(`/v1/fields/${legacy.id}/restore`)
  })

  it("finds a field by API key on a later page, reading no further", async () => {
    const title = field({ key: "title" })
    const others = Array.from({ length: 100 }, (_, i) =>
      field({
        key: `other_${i}`,
        id: `fld_01J9ZQ3F8X5W2K7M4N6P${String(i).padStart(4, "0")}`,
      })
    )
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/fields": (request) => {
          const cursor = new URL(request.url).searchParams.get("cursor")
          return contractResponse(
            "fields_list",
            cursor === "page-3"
              ? page([])
              : cursor === "page-2"
                ? page([title], "page-3")
                : page(others, "page-2")
          )
        },
        [`PATCH /v1/fields/${title.id}`]: () =>
          contractResponse("fields_update", { ...title, name: "Headline" }),
      },
    })

    await t.ok(["fields", "update", "posts", "title", "--name", "Headline"])
    expect(
      t.requests.map((r) => {
        const url = new URL(r.url)
        return `${r.method} ${url.pathname} ${url.searchParams.get("cursor")}`
      })
    ).toEqual([
      "GET /v1/collections/posts/fields null",
      "GET /v1/collections/posts/fields page-2",
      `PATCH /v1/fields/${title.id} null`,
    ])
  })

  it("names a field no page has", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/fields": (request) =>
          contractResponse(
            "fields_list",
            new URL(request.url).searchParams.get("cursor")
              ? page([field({ key: "body" })])
              : page([field({ key: "summary" })], "page-2")
          ),
      },
    })

    expect(await run(["fields", "delete", "posts", "title"], t.runtime)).toBe(
      ExitCode.Usage
    )
    expect(t.err()).toContain('No field "title" in posts')
    expect(t.requests).toHaveLength(2)
  })
})

describe("records", () => {
  it("shows a record, and no schedule when it has none", async () => {
    const t = testRuntime({
      routes: {
        [`GET /v1/records/${REC_A}`]: () =>
          contractResponse(
            "records_get",
            record(REC_A, { title: "Hello" }, { published_at: NOW })
          ),
        [`GET /v1/records/${REC_A}/schedule`]: notScheduled,
      },
    })

    await t.ok(["records", "get", REC_A])
    expect(t.out()).toMatch(/status:\s+published/)
    expect(t.out()).toMatch(/title:\s+Hello/)
    expect(t.out()).not.toContain("publishes at")
  })

  it("shows a record to a published-only key, which can't read schedules", async () => {
    const t = testRuntime({
      routes: {
        [`GET /v1/records/${REC_A}`]: () =>
          contractResponse(
            "records_get",
            record(REC_A, { title: "Hello" }, { published_at: NOW })
          ),
        [`GET /v1/records/${REC_A}/schedule`]: () =>
          refused(
            "records_get_schedule",
            "Published-only API keys cannot read schedules"
          ),
      },
    })

    await t.ok(["records", "get", REC_A])
    expect(t.out()).toMatch(/title:\s+Hello/)
  })

  it("reads a comma-separated list as its items, whatever the spacing", async () => {
    const t = testRuntime({
      routes: {
        [`GET /v1/records/${REC_A}`]: () =>
          contractResponse("records_get", record(REC_A, { title: "Hello" })),
        [`GET /v1/records/${REC_A}/schedule`]: () =>
          refused(
            "records_get_schedule",
            "Published-only API keys cannot read schedules"
          ),
      },
    })

    await t.ok(["records", "get", REC_A, "--expand", "author, tags,"])
    const sent = t.requests.find((r) => r.url.includes("expand"))!
    expect(new URL(sent.url).searchParams.getAll("expand")).toEqual([
      "author,tags",
    ])
  })

  it("schedules a record that has no schedule yet", async () => {
    const t = testRuntime({
      routes: {
        [`GET /v1/records/${REC_A}/schedule`]: notScheduled,
        [`PUT /v1/records/${REC_A}/schedule`]: async (request) =>
          contractResponse("records_schedule", {
            object: "schedule",
            record_id: REC_A,
            last_error: null,
            ...(await body(request)),
          }),
      },
    })

    await t.ok(["records", "schedule", REC_A, "--publish-at", "+1h"])
    expect(await body(t.requests[1])).toEqual({
      publish_at: "2026-09-27T13:00:00.000Z",
      unpublish_at: null,
    })
  })

  it("schedules a publish (ISO or relative times) and cancels it", async () => {
    const scheduled = {
      object: "schedule" as const,
      record_id: REC_A,
      publish_at: "2026-09-27T14:00:00.000Z",
      unpublish_at: "2026-10-01T09:00:00.000Z",
      last_error: null,
    }
    const none = { ...scheduled, publish_at: null, unpublish_at: null }
    const t = testRuntime({
      routes: {
        [`GET /v1/records/${REC_A}/schedule`]: () =>
          contractResponse("records_get_schedule", scheduled),
        [`PUT /v1/records/${REC_A}/schedule`]: () =>
          contractResponse("records_schedule", scheduled),
        [`DELETE /v1/records/${REC_A}/schedule`]: () =>
          contractResponse("records_unschedule", none),
      },
    })

    await t.ok([
      "records",
      "schedule",
      REC_A,
      "--publish-at",
      "+2h",
      "--unpublish-at",
      "2026-10-01T11:00:00+02:00",
    ])
    expect(await body(t.requests[0])).toEqual({
      publish_at: "2026-09-27T14:00:00.000Z", // the test clock is 12:00 UTC
      unpublish_at: "2026-10-01T09:00:00.000Z",
    })
    expect(t.out()).toContain(
      "publishes at 2026-09-27T14:00:00.000Z, unpublishes at 2026-10-01T09:00:00.000Z"
    )

    await t.ok(["records", "schedule", REC_A, "--unpublish-at", "none"])
    // The API replaces the whole schedule: the time left out keeps its value.
    expect(t.requests[1].method).toBe("GET")
    expect(await body(t.requests[2])).toEqual({
      publish_at: "2026-09-27T14:00:00.000Z",
      unpublish_at: null,
    })

    await t.ok(["records", "unschedule", REC_A])
    expect(t.requests[3].method).toBe("DELETE")
  })

  it("lists the collection's scheduled changes, soonest first", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/scheduled-changes": () =>
          contractResponse("scheduled_changes_list", {
            data: [
              {
                object: "scheduled_change",
                action: "publish",
                at: "2026-09-28T09:00:00.000Z",
                record_id: REC_A,
                draft_id: null,
              },
              {
                object: "scheduled_change",
                action: "merge",
                at: "2026-09-29T09:00:00.000Z",
                record_id: REC_B,
                draft_id: DRF_A,
              },
            ],
            meta: { next_cursor: null, has_more: false },
          }),
      },
    })

    await t.ok(["records", "scheduled", "posts"])
    expect(new URL(t.requests[0].url).searchParams.get("limit")).toBe("100")
    expect(t.out()).toMatch(
      new RegExp(`2026-09-28T09:00:00.000Z\\s+publish\\s+${REC_A}`)
    )
    expect(t.out()).toMatch(new RegExp(`merge\\s+${REC_B}\\s+${DRF_A}`))
  })

  it("says when nothing is scheduled, latest first with --sort -at", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/scheduled-changes": () =>
          contractResponse("scheduled_changes_list", {
            data: [],
            meta: { next_cursor: null, has_more: false },
          }),
      },
    })

    await t.ok(["records", "scheduled", "posts", "--all", "--sort", "-at"])
    expect(new URL(t.requests[0].url).searchParams.get("sort")).toBe("-at")
    expect(t.out().trim()).toBe("Nothing is scheduled.")
  })

  it("creates records from --set, --data-file and stdin", async () => {
    const created = () =>
      contractResponse("records_create", record(REC_A, { title: "Hello" }), {
        status: 201,
      })
    const t = testRuntime({
      routes: { "POST /v1/collections/posts/records": created },
      files: { "post.json": '{"title": "From file", "tags": ["a"]}' },
    })

    await t.ok([
      "records",
      "create",
      "posts",
      "--data-file",
      "post.json",
      "--set",
      "title=Override",
    ])
    expect(await body(t.requests[0])).toEqual({
      data: { title: "Override", tags: ["a"] },
    })

    const piped = testRuntime({
      routes: { "POST /v1/collections/posts/records": created },
      stdin: '{"title": "Piped"}',
    })
    await piped.ok(["records", "create", "posts", "--data-file", "-"])
    expect(await body(piped.requests[0])).toEqual({ data: { title: "Piped" } })
  })

  it("creates a record published with --publish, in one request", async () => {
    const t = testRuntime({
      routes: {
        "POST /v1/collections/posts/records": () =>
          contractResponse(
            "records_create",
            record(
              REC_A,
              { title: "Live" },
              { published_at: NOW, revision: 2 }
            ),
            { status: 201 }
          ),
      },
    })

    await t.ok([
      "records",
      "create",
      "posts",
      "--set",
      "title=Live",
      "--publish",
    ])

    expect(t.requests).toHaveLength(1)
    expect(await body(t.requests[0])).toEqual({
      data: { title: "Live" },
      publish: true,
    })
    expect(t.out()).toContain(`Created ${REC_A} (revision 2, published)`)
  })

  it("updates the --set fields, sending If-Match with --if-revision", async () => {
    const t = testRuntime({
      routes: {
        [`PATCH /v1/records/${REC_A}`]: () =>
          contractResponse("records_update", record(REC_A, { title: "Mine" })),
      },
    })

    await t.ok([
      "records",
      "update",
      REC_A,
      "--set",
      "title=Mine",
      "--if-revision",
      "1",
    ])
    expect(await body(t.requests[0])).toEqual({ data: { title: "Mine" } })
    expect(t.requests[0].headers.get("If-Match")).toBe('"1"')
  })

  it.each([
    {
      name: "their collection's first single text field",
      schema: () =>
        contractResponse(
          "collections_get",
          collection({
            fields: [
              field({
                key: "job",
                type: "relation",
                configuration: { target_collection_id: COLLECTION_ID },
              }),
              field({ key: "tags", multiple: true }),
              field({ key: "applicant" }),
            ],
          })
        ),
      titles: ["Ada Lovelace", ""],
    },
    {
      name: "their first text to a key that can't read the schema",
      schema: () => refused("collections_get", "Missing scope: schema:read"),
      titles: [REC_B, REC_B],
    },
  ])("titles listed records by $name", async ({ schema, titles }) => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts": schema,
        "GET /v1/collections/posts/records": () =>
          contractResponse(
            "records_list",
            page([
              record(REC_A, {
                job: REC_B,
                tags: ["a"],
                applicant: "Ada Lovelace",
              }),
              record(REC_B, { job: REC_B, tags: ["b"], applicant: null }),
            ])
          ),
      },
    })

    await t.ok(["records", "list", "posts"])
    const rows = t.out().split("\n").slice(2, 4)
    expect(rows.map((row) => row.split(/ {2,}/)[4] ?? "")).toEqual(titles)
  })

  it("keeps the filters on every page with --all", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/records": (request) =>
          new URL(request.url).searchParams.get("cursor")
            ? contractResponse(
                "records_list",
                page([record(REC_B, { title: "Two" })])
              )
            : contractResponse(
                "records_list",
                page([record(REC_A, { title: "One" })], "next-page")
              ),
      },
    })

    await t.ok([
      "--json",
      "records",
      "list",
      "posts",
      "--all",
      "--status",
      "published",
      "--filter",
      "category=news",
      "--filter",
      "price<50",
      "--sort",
      "-price",
    ])
    expect(t.json().data.map((r: { id: string }) => r.id)).toEqual([
      REC_A,
      REC_B,
    ])
    const [first, second] = t.requests.map((r) =>
      Object.fromEntries(new URL(r.url).searchParams)
    )
    expect(first).toEqual({
      "filter[published_at][exists]": "true",
      "filter[category]": "news",
      "filter[price][lt]": "50",
      sort: "-price",
      limit: "100",
    })
    expect(second).toEqual({ ...first, cursor: "next-page" })
    expect(t.requests).toHaveLength(2)
  })

  it("writes no export when a later page fails", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/records": (request) =>
          new URL(request.url).searchParams.get("cursor")
            ? contractResponse(
                "records_list",
                {
                  error: {
                    type: "invalid_request",
                    message: "The cursor has expired",
                    request_id: "req_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
                  },
                },
                { status: 400 }
              )
            : contractResponse(
                "records_list",
                page([record(REC_A, { title: "One" })], "next-page")
              ),
      },
    })

    expect(
      await run(
        ["records", "export", "posts", "--output", "backup.jsonl"],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)
    expect(t.requests).toHaveLength(2)
    expect(t.err()).toContain("The cursor has expired")
    expect(t.written).toEqual({})
  })

  it("shows history and diffs", async () => {
    const t = testRuntime({
      routes: {
        [`GET /v1/records/${REC_A}/revisions`]: () =>
          contractResponse(
            "record_revisions_list",
            page([revision(2, { note: "Fix typo" }), revision(1)])
          ),
        [`GET /v1/records/${REC_A}/diff`]: () =>
          contractResponse("records_diff", {
            object: "record_diff",
            record_id: REC_A,
            from: 1,
            to: 2,
            changes: [
              {
                field: "title",
                field_id: "fld_1",
                field_deleted: false,
                kind: "changed",
                before: "Helo",
                after: "Hello",
              },
            ],
          }),
      },
    })

    await t.ok(["records", "history", REC_A])
    expect(t.out()).toMatch(/2\s+update\s+ci\s+cli\s+title\s+\S+\s+Fix typo/)

    await t.ok(["records", "diff", REC_A, "--from", "1", "--to", "2"])
    expect(t.out()).toContain("title (changed): Helo → Hello")
  })

  it("filters history and shows one revision in full", async () => {
    const t = testRuntime({
      routes: {
        [`GET /v1/records/${REC_A}/revisions`]: () =>
          contractResponse("record_revisions_list", page([revision(2)])),
        [`GET /v1/records/${REC_A}/revisions/2`]: () =>
          contractResponse("record_revisions_get", {
            ...revision(2),
            published_at: null,
            data: { title: "Hello" },
            changes: [
              {
                field: "title",
                field_id: "fld_1",
                field_deleted: false,
                kind: "changed",
                before: "Helo",
                after: "Hello",
              },
            ],
          }),
      },
    })

    await t.ok([
      "records",
      "history",
      REC_A,
      "--operation",
      "publish",
      "--actor",
      "usr_1",
      "--since",
      "2026-09-01T00:00:00Z",
    ])
    const filtered = new URL(t.requests[0].url).searchParams
    expect(filtered.get("filter[operation]")).toBe("publish")
    expect(filtered.get("filter[actor_id]")).toBe("usr_1")
    expect(filtered.get("filter[created_at][gte]")).toBe("2026-09-01T00:00:00Z")

    await t.ok(["records", "revision", REC_A, "2"])
    expect(t.out()).toMatch(/title:\s+Hello/)
    expect(t.out()).toContain("title (changed): Helo → Hello")
  })

  it("previews and performs reverts", async () => {
    const t = testRuntime({
      routes: {
        [`POST /v1/records/${REC_A}/revisions/1/revert`]: (request) =>
          new URL(request.url).searchParams.get("dry_run") === "true"
            ? contractResponse("record_revisions_revert", {
                object: "revert_preview",
                record_id: REC_A,
                to_revision: 1,
                data: { title: "Helo" },
                changes: [
                  {
                    field: "title",
                    field_id: "fld_1",
                    field_deleted: false,
                    kind: "changed",
                    before: "Hello",
                    after: "Helo",
                  },
                ],
              })
            : contractResponse(
                "record_revisions_revert",
                record(REC_A, { title: "Helo" }, { revision: 3 })
              ),
      },
    })

    await t.ok(["records", "revert", REC_A, "1", "--dry-run"])
    expect(t.out()).toContain(
      "Dry run: reverting to revision 1 would change:\ntitle (changed): Hello → Helo"
    )

    await t.ok(["records", "revert", REC_A, "1"])
    expect(t.out()).toContain(
      `Reverted ${REC_A} to revision 1 (now revision 3)`
    )
  })

  it("exports every record as JSON Lines, keeping stdout pure", async () => {
    const rows = [
      record(REC_A, { title: "One" }),
      record(REC_B, { title: "Two" }),
    ]
    const routes = {
      "GET /v1/collections/posts/records": () =>
        contractResponse("records_list", page(rows)),
    }

    const toStdout = testRuntime({ routes })
    await toStdout.ok(["records", "export", "posts"])
    expect(
      toStdout
        .out()
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l).id)
    ).toEqual([REC_A, REC_B])
    expect(toStdout.err()).toBe("Exported 2 records\n")

    const toFile = testRuntime({ routes })
    await toFile.ok(["records", "export", "posts", "--output", "backup.jsonl"])
    expect(toFile.text("backup.jsonl").trim().split("\n")).toHaveLength(2)
  })

  it.each([["list"], ["export"]])(
    "%ss deleted records with --deleted",
    async (command) => {
      const t = testRuntime({
        routes: {
          "GET /v1/collections/posts": () =>
            contractResponse("collections_get", collection()),
          "GET /v1/collections/posts/records": () =>
            contractResponse(
              "records_list",
              page([record(REC_A, {}, { deleted_at: NOW, purge_after: NOW })])
            ),
        },
      })

      await t.ok(["records", command, "posts", "--deleted"])
      expect(
        new URL(t.requests.at(-1)!.url).searchParams.get("filter[deleted]")
      ).toBe("true")
      expect(t.out()).toContain(REC_A)
    }
  )

  it("imports JSON Lines, reporting failed lines and exiting 1", async () => {
    const lines = [
      JSON.stringify(
        record(REC_A, { title: "Exported" }, { published_at: NOW })
      ),
      JSON.stringify({ title: "" }),
      "",
      JSON.stringify({ title: "Plain" }),
      JSON.stringify(record(REC_B, { title: "Unpublished" })),
    ].join("\n")
    // Each line's copy has an ID of its own, which names the line.
    const copyOf = (line: number) => `rec_01J9ZQ3F8X5W2K7M4N6P0R1S2${line}`
    const lineOf: Record<string, number> = {
      Exported: 1,
      Plain: 4,
      Unpublished: 5,
    }
    const published: string[] = []
    const t = testRuntime({
      files: { "in.jsonl": lines },
      routes: {
        "POST /v1/collections/posts/records": async (request) => {
          const { data } = await body(request)
          return data.title
            ? contractResponse(
                "records_create",
                record(copyOf(lineOf[data.title]), data),
                { status: 201 }
              )
            : contractResponse(
                "records_create",
                validation("Record validation failed", "title", "required"),
                { status: 422 }
              )
        },
        ...Object.fromEntries(
          Object.values(lineOf).map((line) => [
            `POST /v1/records/${copyOf(line)}/publication`,
            () => {
              published.push(copyOf(line))
              return contractResponse(
                "records_publish",
                record(copyOf(line), {}, { published_at: NOW })
              )
            },
          ])
        ),
      },
    })

    expect(
      await run(
        ["--json", "records", "import", "posts", "in.jsonl", "--publish"],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)
    expect(t.json()).toEqual({
      created: 3,
      failed: [
        {
          line: 2,
          error: expect.objectContaining({ type: "validation_error" }),
        },
      ],
    })
    // Only the exported record that was published.
    expect(published).toEqual([copyOf(1)])
  })
})

describe("schema push", () => {
  const fieldOrder = {
    object: "field_order",
    collection_id: COLLECTION_ID,
    field_ids: [],
  }
  const title = field({ key: "title", name: "Title", required: true })
  const code = field({ key: "code", name: "Code", position: 1 })
  const headline = field({ key: "headline", name: "Headline" })
  const push = (
    reorder: Handler,
    schema = "title: { type: text, required: true }\n      headline: text\n      code: text",
    routes: Record<string, Handler> = {}
  ) =>
    testRuntime({
      files: {
        "nohead.schema.yaml": `collections:\n  posts:\n    fields:\n      ${schema}\n`,
      },
      routes: {
        ...routes,
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_list",
            page([collection({ fields: [title, code] })])
          ),
        [`POST /v1/collections/${COLLECTION_ID}/fields`]: () =>
          contractResponse("fields_create", headline, { status: 201 }),
        [`PUT /v1/collections/${COLLECTION_ID}/field-order`]: reorder,
      },
    })

  it.each([
    { added: "a field", spec: "text" },
    // Added after the other changes, which may add the fields it lists.
    {
      added: "a relation that lists fields of its target",
      spec: "{ type: relation, collection: posts, search: { returned: [title] } }",
    },
  ])(
    "adds $added between others, then puts every field in the file's order",
    async ({ spec }) => {
      let order: string[] = []
      const t = push(async (request) => {
        order = (await body(request)).field_ids
        return contractResponse("fields_reorder", fieldOrder)
      }, `title: { type: text, required: true }\n      headline: ${spec}\n      code: text`)

      await t.ok(["schema", "push", "nohead.schema.yaml", "--yes"])
      expect(order).toEqual([title.id, headline.id, code.id])
      expect(t.out()).toBe("Applied 2 changes.\n")
    }
  )

  it("reorders a field renamed in the same push by its new key", async () => {
    let order: string[] = []
    const t = push(
      async (request) => {
        order = (await body(request)).field_ids
        return contractResponse("fields_reorder", fieldOrder)
      },
      "code: text\n      headline: { type: text, required: true, renamed_from: title }",
      {
        [`PATCH /v1/fields/${title.id}`]: () =>
          contractResponse("fields_update", {
            ...title,
            key: "headline",
            name: "Headline",
          }),
      }
    )

    await t.ok(["schema", "push", "nohead.schema.yaml", "--yes"])
    expect(order).toEqual([code.id, title.id])
  })

  it("migrates a field into a unique one, checked by the dry run", async () => {
    let sent: Record<string, unknown> = {}
    const t = push(
      () => contractResponse("fields_reorder", fieldOrder),
      "title: { type: text, required: true }\n      headline: text\n      code: { type: integer, unique: true }",
      {
        [`POST /v1/collections/${COLLECTION_ID}/migrations`]: async (
          request
        ) => {
          sent = await body(request)
          return contractResponse(
            "migrations_create",
            migrationPreview({
              field_id: code.id,
              to: { type: "integer", configuration: { unique: true } },
              records: { total: 1, invalid: 1 },
            })
          )
        },
      }
    )

    expect(
      await run(
        ["schema", "push", "nohead.schema.yaml", "--yes", "--allow-migrations"],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)
    expect(sent).toMatchObject({
      type: "integer",
      configuration: { unique: true },
    })
    expect(t.err()).toContain("cannot be converted")
  })

  it("migrates with only the options that change, as the API merges them", async () => {
    let sent: Record<string, unknown> = {}
    const short = field({
      key: "code",
      name: "Code",
      position: 1,
      configuration: { max_length: 8, description: "Short" },
    })
    const t = testRuntime({
      files: {
        "nohead.schema.yaml":
          "collections:\n  posts:\n    fields:\n      title: { type: text, required: true }\n      code: { type: long_text, description: Short }\n",
      },
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_list",
            page([collection({ fields: [title, short] })])
          ),
        [`POST /v1/collections/${COLLECTION_ID}/migrations`]: async (
          request
        ) => {
          sent = await body(request)
          return contractResponse(
            "migrations_create",
            migrationPreview({
              field_id: short.id,
              from: { configuration: short.configuration },
              to: {
                type: "long_text",
                configuration: { description: "Short" },
              },
              records: { total: 1, invalid: 1 },
            })
          )
        },
      },
    })

    await run(
      ["schema", "push", "nohead.schema.yaml", "--yes", "--allow-migrations"],
      t.runtime
    )
    // The description carries over as it is; the length the file drops goes.
    expect(sent).toMatchObject({
      type: "long_text",
      configuration: { max_length: null },
    })
    expect(Object.keys(sent.configuration as object)).toEqual(["max_length"])
  })

  it("asks for another push when the fields changed during it", async () => {
    const t = push(() =>
      contractResponse(
        "fields_reorder",
        validation("Fields could not be reordered", "field_ids", "invalid"),
        { status: 422 }
      )
    )

    expect(
      await run(["schema", "push", "nohead.schema.yaml", "--yes"], t.runtime)
    ).toBe(ExitCode.ApiError)
    expect(t.err()).toContain(
      "posts: its fields changed during the push, so they were not put in the file's order; run the push again"
    )
  })
})

// Scripts and CI rely on these: the file a pull writes, and what diff and
// push answer for it (output and exit codes).
describe("schema pull, diff and push refusals", () => {
  const title = field({ key: "title", name: "Title", required: true })
  const summary = field({ key: "summary", name: "Summary", position: 1 })
  const FILE = "nohead.schema.yaml"
  const project = (
    files: Record<string, string> = {},
    routes: Record<string, Handler> = {}
  ) =>
    testRuntime({
      files,
      routes: {
        ...routes,
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_list",
            page([collection({ fields: [title, summary] })])
          ),
      },
    })
  const file = (fields: string) => ({
    [FILE]: `collections:\n  posts:\n    name: Posts\n    fields:\n${fields}`,
  })
  // The project above plus a field, and with summary as long text.
  const ADDS_BODY = file(
    "      title: { type: text, required: true }\n      summary: text\n      body: long_text\n"
  )
  const RETYPES_SUMMARY = file(
    "      title: { type: text, required: true }\n      summary: long_text\n"
  )
  const methods = (t: ReturnType<typeof project>) =>
    t.requests.map((r) => r.method)
  // The file a pull writes for the project above.
  const pulled = async () => {
    const t = project()
    await t.ok(["schema", "pull"])
    return t.text(FILE)
  }

  it("pulls the schema to a file, or to stdout with --output -", async () => {
    const t = project()
    await t.ok(["schema", "pull"])
    expect(fromYaml(t.text(FILE), FILE)).toEqual(
      fromYaml(
        "collections:\n  posts:\n    name: Posts\n    fields:\n      title: { type: text, required: true, name: Title }\n      summary: { type: text, name: Summary }\n",
        FILE
      )
    )
    expect(t.out()).toContain(`to ${FILE}`)

    const stdout = project()
    await stdout.ok(["schema", "pull", "--output", "-"])
    expect(stdout.out()).toBe(t.text(FILE))
    expect(stdout.written).toEqual({})
  })

  it("writes the same types from the file and, with --remote, the project", async () => {
    const t = project({ [FILE]: await pulled() })
    await t.ok(["schema", "types"])
    expect(t.text("nohead-types.d.ts")).toContain(
      "export interface PostsData {"
    )
    expect(t.out()).toContain("to nohead-types.d.ts")
    expect(t.requests).toEqual([])

    const remote = project()
    await remote.ok(["schema", "types", "--remote", "--output", "-"])
    expect(remote.out()).toBe(t.text("nohead-types.d.ts"))
    expect(remote.written).toEqual({})
  })

  it("finds nothing to change in the file it pulled", async () => {
    const t = project({ [FILE]: await pulled() })

    await t.ok(["schema", "diff", "--exit-code"])
    expect(t.out()).toBe("Schema is up to date.\n")
    await t.ok(["schema", "push", "--yes"])
    expect(t.out()).toBe("Schema is up to date.\n".repeat(2))
    expect(new Set(methods(t))).toEqual(new Set(["GET"]))
  })

  it("exits 1 from diff --exit-code when the file differs, showing the plan", async () => {
    const t = project(ADDS_BODY)

    expect(await run(["schema", "diff"], t.runtime)).toBe(ExitCode.Success)
    expect(t.out()).toContain("+ field posts.body")
    expect(
      await run(["--json", "schema", "diff", "--exit-code"], t.runtime)
    ).toBe(ExitCode.ApiError)
    expect(JSON.parse(t.err()).error.type).toBe("schema_differs")
    expect(new Set(methods(t))).toEqual(new Set(["GET"]))
  })

  it("shows the plan and changes nothing when push has no --yes", async () => {
    const t = project(ADDS_BODY)

    expect(await run(["schema", "push"], t.runtime)).toBe(ExitCode.Usage)
    expect(t.err()).toContain("+ field posts.body")
    expect(t.err()).toContain("run again with --yes to apply this plan")
    expect(new Set(methods(t))).toEqual(new Set(["GET"]))
  })

  // The diff names the file push was given, ready for a shell.
  it.each([
    [FILE, [], "nohead schema diff --json"],
    [
      "it's mine.yaml",
      ["it's mine.yaml"],
      "nohead schema diff 'it'\\''s mine.yaml' --json",
    ],
    ["-x.yaml", ["--", "-x.yaml"], "nohead schema diff ./-x.yaml --json"],
  ])(
    "points --json to the plan, which it leaves out, when push of %s has no --yes",
    async (name, args, diff) => {
      const t = project({ [name]: ADDS_BODY[FILE] })

      expect(await run(["--json", "schema", "push", ...args], t.runtime)).toBe(
        ExitCode.Usage
      )
      expect(JSON.parse(t.err()).error.message).toContain(`\`${diff}\``)
    }
  )

  it("refuses a push that migrates a field without --allow-migrations, before any dry run", async () => {
    const t = project(RETYPES_SUMMARY)

    expect(await run(["schema", "push", "--yes"], t.runtime)).toBe(
      ExitCode.Usage
    )
    expect(t.err()).toContain("push with --allow-migrations")
    expect(new Set(methods(t))).toEqual(new Set(["GET"]))
  })

  const preview = (
    to: Partial<Pick<Field, "type" | "required">>,
    records: Record<string, number>
  ) =>
    contractResponse(
      "migrations_create",
      migrationPreview({
        field_id: summary.id,
        to,
        records: { total: 1, ...records },
      })
    )

  it("previews a migration's effect on records in diff", async () => {
    let sent: Record<string, unknown> = {}
    let dryRun: string | null = null
    const t = project(RETYPES_SUMMARY, {
      [`POST /v1/collections/${COLLECTION_ID}/migrations`]: async (request) => {
        sent = await body(request)
        dryRun = new URL(request.url).searchParams.get("dry_run")
        return preview({ type: "long_text" }, { converted: 1 })
      },
    })

    await t.ok(["schema", "diff"])
    expect(sent).toMatchObject({ type: "long_text" })
    expect(dryRun).toBe("true")
    expect(t.out()).toContain(
      "posts.summary migration preview (conditional): 1 record, 1 converted"
    )
  })

  it("shows a migration without previewing it in diff --no-preview", async () => {
    const t = project(RETYPES_SUMMARY)

    await t.ok(["schema", "diff", "--no-preview"])
    expect(t.out()).toContain("! field posts.summary")
    expect(t.out()).not.toContain("migration preview")
    expect(new Set(methods(t))).toEqual(new Set(["GET"]))
  })

  it("refuses to make a field required while records lack it, changing nothing", async () => {
    const t = project(
      file(
        "      title: { type: text, required: true }\n      summary: { type: text, required: true }\n"
      ),
      {
        [`POST /v1/collections/${COLLECTION_ID}/migrations`]: () =>
          preview({ required: true }, { invalid: 1 }),
      }
    )

    expect(await run(["schema", "push", "--yes"], t.runtime)).toBe(
      ExitCode.ApiError
    )
    expect(t.err()).toContain(
      "posts.summary: 1 record would not meet the new settings"
    )
    // Only the dry run was sent.
    const writes = t.requests.filter((r) => r.method !== "GET")
    expect(
      writes.map((r) => new URL(r.url).searchParams.get("dry_run"))
    ).toEqual(["true"])
  })
})

// A field's `search` group: what searches match and public search hits
// return. A relation lists the related collection's fields by key in the
// file and by ID in the API.
describe("schema: search settings", () => {
  const PEOPLE_ID = "col_01J9ZQ3F8X5W2K7M4N6P0PEPLE"
  const name = field({ key: "name", name: "Name", collection_id: PEOPLE_ID })
  const role = field({
    key: "role",
    name: "Role",
    collection_id: PEOPLE_ID,
    position: 1,
  })
  const people = collection({
    id: PEOPLE_ID,
    slug: "people",
    name: "People",
    fields: [name, role],
  })
  const title = field({ key: "title", name: "Title" })
  const longText = field({
    key: "body",
    name: "Body",
    type: "long_text",
    position: 1,
    configuration: { search: { returned: false } },
  })
  const cover = field({
    key: "cover",
    name: "Cover",
    type: "asset",
    position: 2,
    configuration: { search: { returned: ["image_url", "alt"] } },
  })
  const author = field({
    key: "author",
    name: "Author",
    type: "relation",
    position: 3,
    configuration: {
      target_collection_id: PEOPLE_ID,
      search: {
        searchable: [role.id],
        // A field deleted since stays listed in the API; search skips it.
        returned: [name.id, field({ key: "gone" }).id],
      },
    },
  })
  const FILE = "nohead.schema.yaml"
  const project = (
    files: Record<string, string> = {},
    routes: Record<string, Handler> = {}
  ) =>
    testRuntime({
      files,
      routes: {
        ...routes,
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_list",
            page([
              people,
              collection({ fields: [title, longText, cover, author] }),
            ])
          ),
      },
    })
  const fieldsOf = (yaml: string, slug: string) =>
    Object.fromEntries(
      fromYaml(yaml, FILE)
        .find((c) => c.slug === slug)!
        .fields.map((f) => [f.key, f.options])
    )

  it("pulls a relation's related fields as keys, and an asset's parts", async () => {
    const t = project()
    await t.ok(["schema", "pull"])

    expect(fieldsOf(t.text(FILE), "posts")).toEqual({
      title: {},
      body: { search: { returned: false } },
      cover: { search: { returned: ["image_url", "alt"] } },
      author: {
        collection: "people",
        search: { searchable: ["role"], returned: ["name"] },
      },
    })
    // The file it pulled has nothing to change.
    const again = project({ [FILE]: t.text(FILE) })
    await again.ok(["schema", "diff", "--exit-code"])
    expect(again.out()).toBe("Schema is up to date.\n")
  })

  it.each([
    [
      "returned",
      "searchable: [role], returned: [name, role]",
      { search: { returned: [name.id, role.id] } },
    ],
    [
      "searchable",
      "searchable: [name, role], returned: [name]",
      { search: { searchable: [name.id, role.id] } },
    ],
  ])("pushes a relation's %s fields as IDs", async (_option, search, sent) => {
    const t = project(
      {
        [FILE]: `collections:\n  people:\n    fields:\n      name: text\n      role: text\n  posts:\n    fields:\n      title: text\n      body: { type: long_text, search: { returned: false } }\n      cover: { type: asset, search: { returned: [image_url, alt] } }\n      author: { type: relation, collection: people, search: { ${search} } }\n`,
      },
      {
        [`PATCH /v1/fields/${author.id}`]: () =>
          contractResponse("fields_update", author),
      }
    )
    await t.ok(["schema", "push", "--yes"])

    const patch = t.requests.find((r) => r.method === "PATCH")!
    expect((await body(patch)).configuration).toEqual(sent)
  })

  // Becoming required, or multiple, is dry-run before anything changes,
  // while the field the relation lists doesn't exist yet.
  const email = field({
    key: "email",
    name: "Email",
    collection_id: PEOPLE_ID,
    position: 2,
  })
  const returnsEmail = "searchable: [role], returned: [name, email]"
  it.each([
    {
      change: "lists it",
      options: "",
      search: returnsEmail,
      dryRun: undefined,
      write: `PATCH /v1/fields/${author.id}`,
      sent: {},
      configuration: { search: { returned: [name.id, email.id] } },
    },
    {
      change: "becomes required and lists it",
      options: "required: true, ",
      search: returnsEmail,
      dryRun: {
        multiple: false,
        required: true,
        configuration: { search: { returned: [name.id] } },
      },
      write: `PATCH /v1/fields/${author.id}`,
      sent: { required: true },
      configuration: { search: { returned: [name.id, email.id] } },
    },
    {
      // The API refuses an empty `searchable`: the dry run leaves it out.
      change: "becomes required and searches only it",
      options: "required: true, ",
      search: "searchable: [email], returned: [name]",
      dryRun: { multiple: false, required: true, configuration: {} },
      write: `PATCH /v1/fields/${author.id}`,
      sent: { required: true },
      configuration: { search: { searchable: [email.id] } },
    },
    {
      change: "becomes multiple and lists it",
      options: "multiple: true, ",
      search: returnsEmail,
      dryRun: {
        multiple: true,
        required: false,
        configuration: { search: { returned: [name.id] } },
      },
      write: `POST /v1/collections/${COLLECTION_ID}/migrations`,
      sent: { multiple: true },
      configuration: { search: { returned: [name.id, email.id] } },
    },
  ])(
    "adds a field to the target before a relation $change, in the same push",
    async ({ options, search, dryRun, write, sent, configuration }) => {
      const relation = {
        type: "relation",
        configuration: { target_collection_id: PEOPLE_ID },
      } as const
      const t = project(
        {
          [FILE]: `collections:\n  posts:\n    fields:\n      title: text\n      body: { type: long_text, search: { returned: false } }\n      cover: { type: asset, search: { returned: [image_url, alt] } }\n      author: { type: relation, collection: people, ${options}search: { ${search} } }\n  people:\n    fields:\n      name: text\n      role: text\n      email: text\n`,
        },
        {
          [`POST /v1/collections/${COLLECTION_ID}/migrations`]: (request) =>
            new URL(request.url).searchParams.get("dry_run") === "true"
              ? contractResponse(
                  "migrations_create",
                  migrationPreview({
                    field_id: author.id,
                    from: relation,
                    to: {},
                    records: {},
                  })
                )
              : contractResponse(
                  "migrations_create",
                  migration("complete", {
                    field_id: author.id,
                    from: relation,
                    to: { multiple: true },
                    records: {},
                  }),
                  { status: 202 }
                ),
          [`POST /v1/collections/${PEOPLE_ID}/fields`]: () =>
            contractResponse("fields_create", email, { status: 201 }),
          [`PATCH /v1/fields/${author.id}`]: () =>
            contractResponse("fields_update", author),
          [`PUT /v1/collections/${PEOPLE_ID}/field-order`]: () =>
            contractResponse("fields_reorder", {
              object: "field_order",
              collection_id: PEOPLE_ID,
              field_ids: [],
            }),
        }
      )
      await t.ok(["schema", "push", "--yes", "--allow-migrations"])

      const requests = t.requests.map((r) => {
        const url = new URL(r.url)
        return `${r.method} ${url.pathname}${url.search}`
      })
      // The dry run leaves out the field the push hasn't added yet.
      const dryRuns = t.requests.filter((r) => r.url.includes("dry_run=true"))
      expect(await Promise.all(dryRuns.map(body))).toEqual(
        dryRun
          ? [
              {
                field_id: author.id,
                type: "relation",
                ...dryRun,
                on_invalid: "fail",
              },
            ]
          : []
      )
      const added = requests.indexOf(`POST /v1/collections/${PEOPLE_ID}/fields`)
      const written = requests.lastIndexOf(write)
      expect(added).toBeGreaterThan(-1)
      expect(added).toBeLessThan(written)
      expect(await body(t.requests[written])).toMatchObject({
        ...sent,
        configuration,
      })
    }
  )

  // Before changing anything, also when the relation becomes required.
  it.each([
    ["returned", ""],
    ["searchable", ""],
    ["returned", "required: true, "],
  ])(
    "refuses a relation's %s key that isn't a field of its target (%s)",
    async (option, required) => {
      const t = project({
        [FILE]: `collections:\n  people:\n    fields:\n      name: text\n      role: text\n  posts:\n    fields:\n      title: text\n      author: { type: relation, collection: people, ${required}search: { ${option}: [name, email] } }\n`,
      })
      expect(await run(["schema", "push", "--yes"], t.runtime)).toBe(
        ExitCode.Usage
      )
      expect(t.err()).toContain(
        `Field author: search.${option} lists email, which isn't a field of people`
      )
      expect(t.requests.filter((r) => r.method !== "GET")).toEqual([])
    }
  )
})

describe("schema push: a relation into a collection the push creates", () => {
  const CATEGORIES_ID = "col_01J9ZQ3F8X5W2K7M4N6P0CATEG"
  const category = field({
    key: "category",
    name: "Category",
    type: "json",
    position: 1,
  })
  const posts = collection({
    fields: [field({ key: "title", name: "Title", required: true }), category],
  })
  const schema = [
    "collections:",
    "  categories:",
    "    fields:",
    "      name: text",
    "  posts:",
    "    fields:",
    "      title: { type: text, required: true }",
    "      category: { type: relation, collection: categories }",
    "",
  ].join("\n")
  const setup = (
    requests: string[],
    sent: Record<string, unknown>[] = [],
    refuse = false
  ) =>
    testRuntime({
      files: { "nohead.schema.yaml": schema },
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([posts])),
        [`POST /v1/projects/${PROJECT_ID}/collections`]: () => {
          requests.push("create categories")
          return contractResponse(
            "collections_create",
            collection({
              id: CATEGORIES_ID,
              name: "Categories",
              slug: "categories",
              fields: [field({ key: "name", collection_id: CATEGORIES_ID })],
            }),
            { status: 201 }
          )
        },
        [`POST /v1/collections/${COLLECTION_ID}/migrations`]: async (
          request
        ) => {
          const change = await body(request)
          const dryRun =
            new URL(request.url).searchParams.get("dry_run") === "true"
          sent.push(change)
          requests.push(dryRun ? "dry run" : "migrate")
          if (refuse)
            return contractResponse(
              "migrations_create",
              validation(
                "Field migration is not possible: json values cannot be converted to relation",
                "type",
                "incompatible"
              ),
              { status: 422 }
            )
          if (dryRun)
            return contractResponse(
              "migrations_create",
              migrationPreview({
                field_id: category.id,
                from: { type: "json" },
                to: {
                  type: "relation",
                  configuration: { target_collection_id: COLLECTION_ID },
                },
                records: { total: 2, unchanged: 1, invalid: 1 },
              })
            )
          return contractResponse(
            "migrations_create",
            migration("complete", {
              field_id: category.id,
              from: { type: "json" },
              to: {
                type: "relation",
                configuration: { target_collection_id: CATEGORIES_ID },
              },
              on_invalid: "clear",
              records: { total: 2, unchanged: 1, cleared: 1 },
            }),
            { status: 202 }
          )
        },
      },
    })

  it("diff says the migration waits for the new collection", async () => {
    const requests: string[] = []
    const t = setup(requests)

    await t.ok(["schema", "diff", "nohead.schema.yaml"])
    // Only a dry run against an existing collection, to check the conversion.
    expect(requests).toEqual(["dry run"])
    expect(t.out()).toContain("+ collection categories")
    expect(t.out()).toContain(
      'posts.category: migrates to a relation into "categories", which this push creates'
    )
  })

  it("push refuses before changing anything without --clear-invalid", async () => {
    const requests: string[] = []
    const t = setup(requests)

    expect(
      await run(
        ["schema", "push", "nohead.schema.yaml", "--yes", "--allow-migrations"],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)
    expect(requests).toEqual(["dry run"])
    expect(t.err()).toContain("(push with --clear-invalid)")
    expect(t.err()).toContain("Nothing was changed.")
  })

  it("push creates the collection, then migrates the field into it", async () => {
    const requests: string[] = []
    const sent: Record<string, unknown>[] = []
    const t = setup(requests, sent)

    await t.ok([
      "schema",
      "push",
      "nohead.schema.yaml",
      "--yes",
      "--allow-migrations",
      "--clear-invalid",
    ])
    expect(requests).toEqual(["dry run", "create categories", "migrate"])
    expect(sent[0]).toMatchObject({
      configuration: { target_collection_id: COLLECTION_ID },
    })
    expect(t.err()).toContain("any value the field holds is cleared")
    expect(sent[1]).toMatchObject({
      field_id: category.id,
      type: "relation",
      configuration: { target_collection_id: CATEGORIES_ID },
      on_invalid: "clear",
    })
  })

  it("push refuses a conversion that isn't possible before creating anything", async () => {
    const requests: string[] = []
    const t = setup(requests, [], true)

    expect(
      await run(
        [
          "schema",
          "push",
          "nohead.schema.yaml",
          "--yes",
          "--allow-migrations",
          "--clear-invalid",
        ],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)
    expect(requests).toEqual(["dry run"])
    expect(t.err()).toContain("Field migration is not possible")
  })

  it("points a relation at the new collection without a dry run", async () => {
    const author = field({
      key: "author",
      name: "Author",
      type: "relation",
      position: 1,
      configuration: { target_collection_id: COLLECTION_ID },
    })
    let patched: Record<string, unknown> = {}
    const t = testRuntime({
      files: {
        "nohead.schema.yaml": schema.replace(
          "category: { type: relation, collection: categories }",
          "author: { type: relation, collection: categories }"
        ),
      },
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_list",
            page([
              collection({
                fields: [
                  field({ key: "title", name: "Title", required: true }),
                  author,
                ],
              }),
            ])
          ),
        [`POST /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_create",
            collection({
              id: CATEGORIES_ID,
              name: "Categories",
              slug: "categories",
              fields: [field({ key: "name", collection_id: CATEGORIES_ID })],
            }),
            { status: 201 }
          ),
        [`PATCH /v1/fields/${author.id}`]: async (request) => {
          patched = await body(request)
          return contractResponse("fields_update", author)
        },
      },
    })

    await t.ok(["schema", "push", "nohead.schema.yaml", "--yes"])
    expect(patched).toMatchObject({
      configuration: { target_collection_id: CATEGORIES_ID },
    })
  })

  // A relation is added once its target exists, after the other fields; one
  // that lists fields of its target, once those exist.
  const company = "company: { type: relation, collection: companies }"
  it.each([
    {
      where: "between other fields, then puts them in the file's order",
      jobs: ["title: text", company, "kind: text"],
      companies: ["name: text"],
      reordered: ["title", "company", "kind"],
    },
    {
      where: "last, with no reorder",
      jobs: ["title: text", "kind: text", company],
      companies: ["name: text"],
      reordered: undefined,
    },
    {
      where:
        "listing a field still to come, then puts them in the file's order",
      jobs: [
        "title: text",
        "company: { type: relation, collection: companies, search: { returned: [parent] } }",
        "kind: text",
      ],
      companies: [
        "name: text",
        "parent: { type: relation, collection: companies }",
      ],
      reordered: ["title", "company", "kind"],
    },
  ])(
    "creates a collection with a relation into a later one $where",
    async ({ jobs, companies, reordered }) => {
      const JOBS_ID = "col_01J9ZQ3F8X5W2K7M4N6P0R1JOBS"
      const COMPANIES_ID = "col_01J9ZQ3F8X5W2K7M4N6P0COMPS"
      const ids: Record<string, string> = {
        jobs: JOBS_ID,
        companies: COMPANIES_ID,
      }
      const addField = (collectionId: string) => async (request: Request) =>
        contractResponse(
          "fields_create",
          field({
            key: (await body(request)).key,
            collection_id: collectionId,
          }),
          { status: 201 }
        )
      let order: string[] | undefined
      const t = testRuntime({
        files: {
          "nohead.schema.yaml": [
            "collections:",
            "  jobs:",
            "    fields:",
            ...jobs.map((line) => `      ${line}`),
            "  companies:",
            "    fields:",
            ...companies.map((line) => `      ${line}`),
            "",
          ].join("\n"),
        },
        routes: {
          "GET /v1/me": me,
          [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
            contractResponse("collections_list", page([])),
          [`POST /v1/projects/${PROJECT_ID}/collections`]: async (request) => {
            const { slug, fields } = await body(request)
            return contractResponse(
              "collections_create",
              collection({
                id: ids[slug],
                slug,
                name: slug,
                fields: fields.map(({ key }: { key: string }) =>
                  field({ key, collection_id: ids[slug] })
                ),
              }),
              { status: 201 }
            )
          },
          [`POST /v1/collections/${JOBS_ID}/fields`]: addField(JOBS_ID),
          [`POST /v1/collections/${COMPANIES_ID}/fields`]:
            addField(COMPANIES_ID),
          [`PUT /v1/collections/${JOBS_ID}/field-order`]: async (request) => {
            order = (await body(request)).field_ids
            return contractResponse("fields_reorder", {
              object: "field_order",
              collection_id: JOBS_ID,
              field_ids: order,
            })
          },
        },
      })

      await t.ok(["schema", "push", "nohead.schema.yaml", "--yes"])
      expect(order).toEqual(reordered?.map((key) => field({ key }).id))
    }
  )
})

describe("schema push: the organization's collection limit", () => {
  const schema = [
    "collections:",
    "  posts:",
    "    fields:",
    "      title: { type: text, required: true }",
    "  people:",
    "    fields:",
    "      name: text",
    "  pages:",
    "    fields:",
    "      name: text",
    "",
  ].join("\n")
  const setup = (usage: number, limit: number | null, created: string[]) =>
    testRuntime({
      files: { "nohead.schema.yaml": schema },
      routes: {
        "GET /v1/me": () =>
          contractResponse("me_get", {
            ...ME,
            api_key: {
              ...ME.api_key,
              scopes: ["schema:write" as const],
              collections: { usage, limit },
            },
          }),
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_list",
            page([
              collection({
                fields: [
                  field({ key: "title", name: "Title", required: true }),
                ],
              }),
            ])
          ),
        [`POST /v1/projects/${PROJECT_ID}/collections`]: async (request) => {
          const { slug, fields } = await body(request)
          created.push(slug)
          return contractResponse(
            "collections_create",
            collection({
              id: `col_01J9ZQ3F8X5W2K7M4N6P0${slug.toUpperCase().padEnd(5, "0").slice(0, 5)}`,
              name: slug,
              slug,
              fields: fields.map(({ key }: { key: string }) => field({ key })),
            }),
            { status: 201 }
          )
        },
      },
    })

  it("push refuses a file that won't fit before creating anything", async () => {
    const created: string[] = []
    const t = setup(4, 5, created)

    expect(
      await run(["schema", "push", "nohead.schema.yaml", "--yes"], t.runtime)
    ).toBe(ExitCode.ApiError)
    expect(created).toEqual([])
    expect(t.err()).toContain(
      "Your plan allows 5 collections per project, and this project has room for 1; this would create 2. Nothing was changed"
    )
  })

  it("diff says how many are left, and that push would be refused", async () => {
    const t = setup(4, 5, [])

    await t.ok(["schema", "diff", "nohead.schema.yaml"])
    expect(t.out()).toContain(
      "has room for 1; this would create 2. Push would be refused before changing anything."
    )
  })

  it("push creates every collection when they fit", async () => {
    const created: string[] = []
    const t = setup(1, 5, created)

    await t.ok(["schema", "push", "nohead.schema.yaml", "--yes"])
    expect(created).toEqual(["people", "pages"])
  })

  it("doesn't count when the plan has no limit", async () => {
    const created: string[] = []
    const t = setup(40, null, created)

    await t.ok(["schema", "diff", "nohead.schema.yaml"])
    expect(t.out()).toContain("+ collection pages")
    expect(t.out()).not.toContain("room for")
    await t.ok(["schema", "push", "nohead.schema.yaml", "--yes"])
    expect(created).toEqual(["people", "pages"])
  })
})

/** The field of the fixtures' migrations. */
const price = field({ key: "price", type: "text" })

describe("field migrations", () => {
  const fieldsPage = () => contractResponse("fields_list", page([price]))

  it("previews a migration with sample records", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/products/fields": fieldsPage,
        [`POST /v1/collections/${price.collection_id}/migrations`]: () =>
          contractResponse(
            "migrations_create",
            migrationPreview({
              records: { total: 2, converted: 1, invalid: 1 },
              samples: [
                {
                  record_id: REC_A,
                  deleted_at: null,
                  outcome: "invalid",
                  before: "cheap",
                  after: null,
                  error: {
                    code: "not_convertible",
                    message: "is not a number",
                  },
                },
                {
                  record_id: REC_B,
                  deleted_at: null,
                  outcome: "converted",
                  before: "9.5",
                  after: 9.5,
                  error: null,
                },
              ],
            })
          ),
      },
    })

    await t.ok([
      "fields",
      "migrate",
      "products",
      "price",
      "--type",
      "decimal",
      "--dry-run",
    ])

    const request = t.requests[1]
    expect(new URL(request.url).searchParams.get("dry_run")).toBe("true")
    expect(await body(request)).toEqual({
      field_id: price.id,
      type: "decimal",
      on_invalid: "fail",
    })
    expect(t.out()).toContain("text -> decimal (conditional)")
    expect(t.out()).toContain("2 records: 1 converted, 1 invalid")
    expect(t.out()).toMatch(
      new RegExp(`${REC_A}\\s+invalid\\s+cheap\\s+is not a number`)
    )
    expect(t.out()).toContain("--clear-invalid")
  })

  it("starts a migration with a backfill and waits for it to finish", async () => {
    let polls = 0
    const t = testRuntime({
      routes: {
        "GET /v1/collections/products/fields": fieldsPage,
        [`POST /v1/collections/${price.collection_id}/migrations`]: () =>
          contractResponse("migrations_create", migration("pending"), {
            status: 202,
          }),
        "GET /v1/migrations/mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
          contractResponse(
            "migrations_get",
            migration(++polls < 2 ? "running" : "complete")
          ),
      },
    })

    await t.ok([
      "fields",
      "migrate",
      "products",
      "price",
      "--type",
      "decimal",
      "--required",
      "--backfill-json",
      "0",
      "--clear-invalid",
    ])

    expect(await body(t.requests[1])).toEqual({
      field_id: price.id,
      type: "decimal",
      required: true,
      backfill: 0,
      on_invalid: "clear",
    })
    expect(t.err()).toContain("is pending...")
    expect(t.err()).toContain("is running...")
    expect(t.out()).toContain("mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T  complete")
    expect(t.out()).toContain("2 records: 1 converted")
  })

  it("returns once the migration is accepted with --no-wait", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/products/fields": fieldsPage,
        [`POST /v1/collections/${price.collection_id}/migrations`]: () =>
          contractResponse("migrations_create", migration("pending"), {
            status: 202,
          }),
      },
    })

    await t.ok([
      "fields",
      "migrate",
      "products",
      "price",
      "--type",
      "decimal",
      "--no-wait",
    ])
    expect(t.requests.map((r) => r.method)).toEqual(["GET", "POST"])
    expect(t.out()).toContain("mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T  pending")
  })

  it("polls soon, then backs off to once a second", async () => {
    let polls = 0
    const sleeps: number[] = []
    const t = testRuntime({
      routes: {
        "GET /v1/migrations/mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
          contractResponse(
            "migrations_get",
            migration(++polls < 7 ? "running" : "complete")
          ),
      },
    })
    t.runtime.sleep = async (ms) => void sleeps.push(ms)

    await t.ok([
      "migrations",
      "get",
      "mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
      "--wait",
    ])
    expect(sleeps).toEqual([100, 200, 400, 800, 1000, 1000])
  })

  it("exits non-zero when the migration fails", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/migrations/mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
          contractResponse(
            "migrations_get",
            migration("failed", {
              failure: {
                message:
                  "The migration failed unexpectedly; nothing was changed",
              },
            })
          ),
      },
    })

    expect(
      await run(
        ["migrations", "get", "mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T", "--wait"],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)
    expect(t.err()).toContain("nothing was changed")
  })

  it("lists and cancels migrations", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/products/migrations": () =>
          contractResponse("migrations_list", page([migration("running")])),
        "POST /v1/migrations/mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T/cancel": () =>
          contractResponse(
            "migrations_cancel",
            migration("running", { cancel_requested_at: NOW })
          ),
      },
    })

    await t.ok(["migrations", "list", "products"])
    expect(t.out()).toMatch(
      /mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T\s+running\s+text -> decimal/
    )

    await t.ok(["migrations", "cancel", "mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T"])
    const cancel = t.requests[1]
    expect(`${cancel.method} ${new URL(cancel.url).pathname}`).toBe(
      "POST /v1/migrations/mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T/cancel"
    )
    expect(cancel.headers.get("Idempotency-Key")).toBeTruthy()
    expect(t.out()).toContain("rolls back at its next batch")
  })
})

// The SDK reads the upload URL's expiry against the real clock.
const pendingUpload = {
  ...asset("pending"),
  upload: {
    method: "PUT",
    url: "https://storage.test/bucket/key?X-Amz-Signature=x",
    headers: { "Content-Type": "image/png" },
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
  },
}

/** The API and storage taking an upload: started, put, then completed. */
const uploadRoutes = (
  put: Handler = () => new Response(null, { status: 200 })
): Record<string, Handler> => ({
  "GET /v1/me": me,
  [`POST /v1/projects/${PROJECT_ID}/assets`]: () =>
    contractResponse("assets_upload", pendingUpload, { status: 201 }),
  [`GET /v1/assets/${asset().id}`]: () =>
    contractResponse("assets_get", asset("pending")),
  "PUT /bucket/key": put,
  [`POST /v1/assets/${asset().id}/complete`]: () =>
    contractResponse("assets_complete", asset("ready")),
})

describe("idempotency", () => {
  const created = () =>
    contractResponse("records_create", record(REC_A, { title: "Hi" }), {
      status: 201,
    })

  it("sends --idempotency-key with mutations", async () => {
    const t = testRuntime({
      routes: { "POST /v1/collections/posts/records": created },
    })

    await t.ok([
      "--idempotency-key",
      "deploy-42",
      "records",
      "create",
      "posts",
      "--set",
      "title=Hi",
    ])

    expect(t.requests[0].headers.get("Idempotency-Key")).toBe("deploy-42")
  })

  // Each request has its own key: the API would refuse the second request
  // for reusing the first one's key with another body.
  it.each<{
    command: string[]
    routes: Record<string, Handler>
    writes: string
  }>([
    {
      command: [
        "records",
        "bulk",
        "publish",
        "posts",
        ...Array.from({ length: 101 }, (_, n) => `rec_${n}`),
      ],
      routes: {
        "POST /v1/collections/posts/record-batches": () =>
          contractResponse("records_bulk", {
            object: "record_batch",
            action: "publish",
            succeeded: 0,
            failed: 0,
            results: [],
          }),
      },
      writes: "/record-batches",
    },
    {
      command: ["assets", "upload", "a.png", "b.png"],
      routes: uploadRoutes(),
      writes: `/projects/${PROJECT_ID}/assets`,
    },
  ])(
    "gives each request of $command.0 $command.1 a key of its own from --idempotency-key",
    async ({ command, routes, writes }) => {
      const t = testRuntime({
        files: { "a.png": new Uint8Array([1]), "b.png": new Uint8Array([2]) },
        routes,
      })

      await t.ok(["--idempotency-key", "deploy-42", ...command])

      expect(
        t.requests
          .filter((r) => r.url.endsWith(writes))
          .map((r) => r.headers.get("Idempotency-Key"))
      ).toEqual(["deploy-42:0", "deploy-42:1"])
    }
  )

  it("gives each imported line a key that is the same on every re-run", async () => {
    const file = [
      JSON.stringify({ title: "A" }),
      JSON.stringify({ title: "A" }),
    ].join("\n")
    const keys = async () => {
      const t = testRuntime({
        files: { "in.jsonl": file },
        routes: { "POST /v1/collections/posts/records": created },
      })
      await t.ok(["records", "import", "posts", "in.jsonl"])
      return t.requests.map((r) => r.headers.get("Idempotency-Key"))
    }

    const first = await keys()
    expect(first).toHaveLength(2)
    expect(first[0]).toMatch(/^import-[0-9a-f]{64}:0$/)
    // Identical lines are still separate records.
    expect(first[1]).not.toBe(first[0])
    expect(await keys()).toEqual(first)
  })
})

describe("saved keys", () => {
  const env = { HOME: "/home/ada" }
  const configFile = "/home/ada/.config/nohead/config.json"
  const saved = (keys: Record<string, unknown>) => ({
    [configFile]: JSON.stringify({ keys }),
  })
  const config = (t: ReturnType<typeof testRuntime>) =>
    JSON.parse(t.text(configFile))

  it("never sends a saved key to another API, or any key over plain http", async () => {
    const elsewhere = testRuntime({
      env: { ...env, NOHEAD_API_URL: "https://attacker.example" },
      files: saved({
        [PROJECT_ID]: {
          api_url: "https://saved.example",
          api_key: "nohead_sk_saved",
        },
      }),
    })
    expect(
      await run(["--project", PROJECT_ID, "whoami"], elsewhere.runtime)
    ).toBe(ExitCode.Usage)
    expect(elsewhere.err()).toContain(
      `The API key saved for project ${PROJECT_ID} is for https://saved.example, not https://attacker.example`
    )
    // Not chosen, the key is not this API's only key either.
    expect(await run(["whoami"], elsewhere.runtime)).toBe(ExitCode.Usage)
    expect(elsewhere.err()).toContain(
      "No API key saved for https://attacker.example"
    )
    expect(elsewhere.requests).toHaveLength(0)

    const insecure = testRuntime({
      env: {
        ...env,
        NOHEAD_API_URL: "http://api.example.com",
        NOHEAD_API_KEY: "nohead_sk_env",
      },
    })
    expect(await run(["whoami"], insecure.runtime)).toBe(ExitCode.Usage)
    expect(insecure.err()).toContain(
      "Refusing to send credentials to http://api.example.com: use https"
    )
    expect(insecure.requests).toHaveLength(0)
  })

  describe("choosing the project, and with it the key", () => {
    const keys = {
      [PROJECT_ID]: {
        api_url: "http://saved.test",
        api_key: "nohead_sk_saved",
        name: "laptop",
      },
      prj_ci: { api_url: "http://ci.test", api_key: "nohead_sk_ci" },
    }
    const list = () =>
      contractResponse("collections_list", page([collection()]))
    const setup = (
      vars: Record<string, string>,
      options: { files?: Record<string, string>; cwd?: string } = {}
    ) =>
      testRuntime({
        env: { ...env, ...vars },
        files: { ...saved(keys), ...options.files },
        cwd: options.cwd,
        routes: {
          "GET /v1/me": me,
          ...Object.fromEntries(
            [PROJECT_ID, "prj_ci", "prj_env", "prj_flag"].map((id) => [
              `GET /v1/projects/${id}/collections`,
              list,
            ])
          ),
        },
      })
    const linked = (project: string) => JSON.stringify({ project })
    // Where each request went, and with which key.
    const sent = (t: ReturnType<typeof setup>) =>
      t.requests.map((r) => {
        const url = new URL(r.url)
        return `${url.origin}${url.pathname} ${r.headers.get("Authorization")}`
      })

    it("takes --project, then NOHEAD_PROJECT, then nohead.json", async () => {
      const t = setup({}, { files: { "/work/nohead.json": linked("prj_ci") } })
      await t.ok(["collections", "list"])
      t.runtime.env = { ...env, NOHEAD_PROJECT: PROJECT_ID }
      await t.ok(["collections", "list"])
      await t.ok(["--project", "prj_ci", "collections", "list"])
      expect(sent(t)).toEqual([
        "http://ci.test/v1/projects/prj_ci/collections Bearer nohead_sk_ci",
        `http://saved.test/v1/projects/${PROJECT_ID}/collections Bearer nohead_sk_saved`,
        "http://ci.test/v1/projects/prj_ci/collections Bearer nohead_sk_ci",
      ])
    })

    it("finds the nearest nohead.json in a parent folder", async () => {
      const t = setup(
        {},
        {
          cwd: "/work/site/src/pages",
          files: {
            "/work/nohead.json": linked("prj_ci"),
            "/work/site/nohead.json": linked(PROJECT_ID),
          },
        }
      )
      await t.ok(["collections", "list"])
      t.runtime.cwd = () => "/work/docs"
      await t.ok(["collections", "list"])
      expect(sent(t)).toEqual([
        `http://saved.test/v1/projects/${PROJECT_ID}/collections Bearer nohead_sk_saved`,
        "http://ci.test/v1/projects/prj_ci/collections Bearer nohead_sk_ci",
      ])
    })

    it("uses the only saved key, for the API URL when one is set", async () => {
      const only = testRuntime({
        env,
        files: saved({ prj_ci: keys.prj_ci }),
        routes: { "GET /v1/projects/prj_ci/collections": list },
      })
      await only.ok(["collections", "list"])
      expect(sent(only)).toEqual([
        "http://ci.test/v1/projects/prj_ci/collections Bearer nohead_sk_ci",
      ])

      const t = setup({ NOHEAD_API_URL: "http://ci.test" })
      await t.ok(["collections", "list"])
      expect(sent(t)).toEqual([
        "http://ci.test/v1/projects/prj_ci/collections Bearer nohead_sk_ci",
      ])
    })

    it("asks which project with several saved keys and none chosen", async () => {
      const t = setup({})
      expect(await run(["collections", "list"], t.runtime)).toBe(ExitCode.Usage)
      expect(t.err()).toContain(
        `API keys are saved for several projects: ${PROJECT_ID} (laptop), prj_ci; to choose one, pass --project, set NOHEAD_PROJECT, or run \`nohead link <project>\` in this folder`
      )
      expect(t.requests).toHaveLength(0)

      // A command that needs no key still runs.
      t.runtime.fetch = async () =>
        contractResponse("health_check", {
          status: "ok",
          version: "v1",
          time: NOW,
        })
      await t.ok(["health"])
    })

    it("says to log in when the chosen project has no saved key", async () => {
      const flag = setup({})
      expect(
        await run(["--project", "prj_new", "collections", "list"], flag.runtime)
      ).toBe(ExitCode.Usage)
      expect(flag.err()).toContain(
        "No API key saved for project prj_new; run `nohead login` and choose that project"
      )

      const link = setup(
        {},
        { cwd: "/work/app", files: { "/work/nohead.json": linked("prj_new") } }
      )
      expect(await run(["collections", "list"], link.runtime)).toBe(
        ExitCode.Usage
      )
      expect(link.err()).toContain(
        "No API key saved for project prj_new, which /work/nohead.json links to; run `nohead login`"
      )
      expect([...flag.requests, ...link.requests]).toHaveLength(0)
    })

    it("refuses a nohead.json that is not JSON or names no project", async () => {
      const broken = setup({}, { files: { "/work/nohead.json": "{" } })
      expect(await run(["collections", "list"], broken.runtime)).toBe(
        ExitCode.Usage
      )
      expect(broken.err()).toContain(
        "/work/nohead.json is not valid JSON; fix or delete it"
      )
      // Given a project, the CLI never reads it.
      await broken.ok(["--project", "prj_ci", "collections", "list"])

      const empty = setup(
        {},
        { files: { "/work/nohead.json": '{ "project": 42 }' } }
      )
      expect(await run(["collections", "list"], empty.runtime)).toBe(
        ExitCode.Usage
      )
      expect(empty.err()).toContain(
        "/work/nohead.json names no project; run `nohead link <project>` or delete it"
      )
    })

    // A key from the environment brings its own project; a folder's
    // nohead.json is for saved keys.
    it("ignores nohead.json for NOHEAD_API_KEY, asking the API for its project", async () => {
      const t = setup(
        { NOHEAD_API_KEY: "nohead_sk_env" },
        { files: { "/work/nohead.json": linked("prj_ci") } }
      )
      await t.ok(["collections", "list"])
      t.runtime.env = { ...t.runtime.env, NOHEAD_PROJECT: "prj_env" }
      await t.ok(["collections", "list"])
      await t.ok(["--project", "prj_flag", "collections", "list"])
      t.runtime.env = { ...env, NOHEAD_API_KEY: "nohead_sk_env" }
      await t.ok(["--project", "prj_flag", "collections", "list"])
      expect(sent(t)).toEqual([
        "https://api.nohead.io/v1/me Bearer nohead_sk_env",
        `https://api.nohead.io/v1/projects/${PROJECT_ID}/collections Bearer nohead_sk_env`,
        "https://api.nohead.io/v1/projects/prj_env/collections Bearer nohead_sk_env",
        "https://api.nohead.io/v1/projects/prj_flag/collections Bearer nohead_sk_env",
        "https://api.nohead.io/v1/projects/prj_flag/collections Bearer nohead_sk_env",
      ])
    })

    it("takes the API URL and key from the environment", async () => {
      const t = setup({
        NOHEAD_API_URL: "http://env.test",
        NOHEAD_API_KEY: "nohead_sk_env",
      })
      await t.ok(["whoami"])
      expect(sent(t)).toEqual(["http://env.test/v1/me Bearer nohead_sk_env"])
      expect(t.out()).toContain("from:    NOHEAD_API_KEY")
    })

    // As in the SDKs: an .envrc's `NOHEAD_API_KEY=` must not hide the key.
    it("treats empty environment variables as unset", async () => {
      const t = setup(
        { NOHEAD_API_URL: "", NOHEAD_API_KEY: "", NOHEAD_PROJECT: "" },
        { files: { "/work/nohead.json": linked(PROJECT_ID) } }
      )
      await t.ok(["whoami"])
      expect(t.out()).toContain("from:    saved key")
      await t.ok(["collections", "list"])
      expect(sent(t)).toEqual([
        "http://saved.test/v1/me Bearer nohead_sk_saved",
        `http://saved.test/v1/projects/${PROJECT_ID}/collections Bearer nohead_sk_saved`,
      ])
    })

    it("says where the project came from in whoami", async () => {
      const t = setup(
        {},
        {
          cwd: "/work/app",
          files: { "/work/nohead.json": linked(PROJECT_ID) },
        }
      )
      await t.ok(["whoami"])
      expect(t.out()).toContain(
        `project: ${PROJECT_ID} (from /work/nohead.json)`
      )

      const json = setup(
        {},
        { cwd: "/work/app", files: { "/work/nohead.json": linked(PROJECT_ID) } }
      )
      await json.ok(["--json", "whoami"])
      expect(json.json()).toEqual({
        ...ME,
        project_id: PROJECT_ID,
        project_source: "nohead.json",
        link_file: "/work/nohead.json",
        credentials: "saved key",
      })

      const sources = async (argv: string[], vars: Record<string, string>) => {
        const s = setup(vars, {
          files: saved({ [PROJECT_ID]: keys[PROJECT_ID] }),
        })
        await s.ok(["--json", ...argv, "whoami"])
        return s.json().project_source
      }
      expect(await sources(["--project", PROJECT_ID], {})).toBe("--project")
      expect(await sources([], { NOHEAD_PROJECT: PROJECT_ID })).toBe(
        "NOHEAD_PROJECT"
      )
      expect(await sources([], {})).toBe("only_saved_key")
      expect(await sources([], { NOHEAD_API_KEY: "nohead_sk_env" })).toBe(
        "NOHEAD_API_KEY"
      )
    })
  })

  describe("a folder's link that isn't used, and odd project names", () => {
    const keys = {
      [PROJECT_ID]: { api_url: "http://api.test", api_key: "nohead_sk_saved" },
    }

    it("says in whoami when NOHEAD_API_KEY overrides the folder's nohead.json", async () => {
      const linked = () =>
        testRuntime({
          env: {
            ...env,
            NOHEAD_API_KEY: "nohead_sk_env",
            NOHEAD_API_URL: "http://api.test",
          },
          files: {
            ...saved(keys),
            "/work/nohead.json": JSON.stringify({ project: "prj_linked" }),
          },
          routes: { "GET /v1/me": me },
        })
      const t = linked()
      await t.ok(["whoami"])
      expect(t.out()).toContain(
        "not used: /work/nohead.json (NOHEAD_API_KEY wins)"
      )

      const json = linked()
      await json.ok(["--json", "whoami"])
      expect(json.json()).toMatchObject({
        project_id: PROJECT_ID,
        project_source: "NOHEAD_API_KEY",
        unused_link_file: "/work/nohead.json",
      })
    })

    it("has no saved key for a project named like an object's own members", async () => {
      for (const name of ["constructor", "__proto__", "toString"]) {
        const t = testRuntime({ env, files: saved(keys), routes: {} })
        expect(
          await run(["--project", name, "collections", "list"], t.runtime)
        ).toBe(ExitCode.Usage)
        expect(t.err()).toContain(`No API key saved for project ${name}`)
        expect(t.requests).toHaveLength(0)
      }
    })

    it("says when the key logged in with isn't for the project this folder uses", async () => {
      const t = testRuntime({
        env: { ...env, NOHEAD_API_URL: "http://api.test" },
        files: {
          "/work/nohead.json": JSON.stringify({ project: "prj_linked" }),
        },
        stdin: "nohead_sk_test0000000_secret\n",
        routes: { "GET /v1/me": me },
      })
      await t.ok(["login"])
      expect(config(t).keys).toHaveProperty(PROJECT_ID)
      expect(t.err()).toContain(
        `Commands here use project prj_linked (from /work/nohead.json), not ${PROJECT_ID}`
      )
    })
  })

  describe("logout", () => {
    const keys = {
      [PROJECT_ID]: {
        api_url: "http://saved.test",
        api_key: "nohead_sk_saved",
        name: "laptop",
      },
      prj_ci: { api_url: "http://ci.test", api_key: "nohead_sk_ci" },
    }

    it("forgets the key of the chosen project only", async () => {
      const t = testRuntime({ env, files: saved(keys) })

      await t.ok(["--project", PROJECT_ID, "logout"])
      expect(config(t)).toEqual({
        keys: { prj_ci: keys.prj_ci },
        connections: {},
      })
      expect(t.out()).toContain(
        `Forgot the API key laptop saved for project ${PROJECT_ID}`
      )
      expect(t.out()).toContain("stays valid until you revoke it")
    })

    it("forgets the linked project's key, or the only one", async () => {
      const t = testRuntime({
        env,
        files: { ...saved(keys), "/work/nohead.json": '{"project":"prj_ci"}' },
      })
      await t.ok(["--json", "logout"])
      expect(t.json()).toEqual({ project_id: "prj_ci", removed: true })
      expect(Object.keys(config(t).keys)).toEqual([PROJECT_ID])

      const only = testRuntime({
        env,
        files: saved({ prj_ci: keys.prj_ci }),
      })
      await only.ok(["logout"])
      expect(config(only)).toEqual({ keys: {}, connections: {} })
    })

    it("asks which project with several keys and none chosen", async () => {
      const t = testRuntime({ env, files: saved(keys) })
      expect(await run(["logout"], t.runtime)).toBe(ExitCode.Usage)
      expect(t.err()).toContain("API keys are saved for several projects")
      expect(t.written).toEqual({})
    })

    it("says when there is nothing to forget", async () => {
      const t = testRuntime({ env, files: saved(keys) })
      await t.ok(["--project", "prj_new", "logout"])
      expect(t.out()).toContain("No API key saved for project prj_new.")

      const none = testRuntime({ env })
      await none.ok(["logout"])
      expect(none.out()).toContain("Not signed in.")
      expect({ ...t.written, ...none.written }).toEqual({})
    })
  })
})

describe("link", () => {
  const env = { HOME: "/home/ada" }
  const configFile = "/home/ada/.config/nohead/config.json"

  it("writes nohead.json in the current folder", async () => {
    const t = testRuntime({ env, cwd: "/work/site" })

    await t.ok(["link", PROJECT_ID])
    expect(t.text("/work/site/nohead.json")).toBe(
      `{\n  "project": "${PROJECT_ID}"\n}\n`
    )
    expect(t.out()).toContain(
      `Linked /work/site/nohead.json to project ${PROJECT_ID}.`
    )
    // No key is saved for it yet.
    expect(t.err()).toContain(
      `No API key is saved for project ${PROJECT_ID}: run \`nohead login\``
    )
  })

  it("says nothing more when the project's key is saved", async () => {
    const t = testRuntime({
      env,
      files: {
        [configFile]: JSON.stringify({
          keys: {
            [PROJECT_ID]: { api_url: "http://api.test", api_key: "k" },
          },
        }),
      },
    })

    await t.ok(["--json", "link", PROJECT_ID])
    expect(t.json()).toEqual({
      project: PROJECT_ID,
      link_file: "/work/nohead.json",
      saved_key: true,
    })
    expect(t.err()).toBe("")
  })

  it("replaces the project in an existing nohead.json, keeping the rest", async () => {
    const t = testRuntime({
      env,
      files: {
        "/work/nohead.json": JSON.stringify({
          project: "prj_old",
          schema: "x.yaml",
        }),
      },
    })

    await t.ok(["link", "prj_new"])
    expect(JSON.parse(t.text("/work/nohead.json"))).toEqual({
      project: "prj_new",
      schema: "x.yaml",
    })
  })

  it("refuses a nohead.json it cannot merge into", async () => {
    const t = testRuntime({
      env,
      files: { "/work/nohead.json": "[1, 2" },
    })

    expect(await run(["link", PROJECT_ID], t.runtime)).toBe(ExitCode.Usage)
    expect(t.err()).toContain(
      "/work/nohead.json is not valid JSON; fix or delete it"
    )
    expect(t.written).toEqual({})
  })
})

describe("assets", () => {
  it("searches assets and lists them by kind", async () => {
    let query: URLSearchParams | undefined
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/assets`]: (request) => {
          query = new URL(request.url).searchParams
          return contractResponse("assets_list", page([asset("ready")]))
        },
      },
    })

    await t.ok([
      "assets",
      "list",
      "--search",
      "hero jpg",
      "--kind",
      "image,video",
    ])
    expect(query?.get("q")).toBe("hero jpg")
    expect(query?.get("filter[kind][in]")).toBe("image,video")
    expect(t.out()).toContain(asset().id)
  })

  it("leaves an empty kind and an empty search out of the query", async () => {
    let query: URLSearchParams | undefined
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/assets`]: (request) => {
          query = new URL(request.url).searchParams
          return contractResponse("assets_list", page([asset()]))
        },
      },
    })

    await t.ok(["assets", "list", "--kind", "image,", "--search", ""])
    expect(query?.get("filter[kind][in]")).toBe("image")
    expect(query?.has("q")).toBe(false)
  })

  it("imports an export's file with its alt text in the upload itself", async () => {
    const exported = asset("ready")
    const t = testRuntime({
      files: {
        "out/manifest.json": exportManifest({
          include_files: true,
        }),
        "out/schema.yaml": "collections: {}\n",
        "out/assets.jsonl": `${JSON.stringify({ ...exported, alt: "The spring menu" })}\n`,
        [`out/assets/${exported.id}`]: new Uint8Array([1, 2, 3]),
      },
      routes: {
        ...uploadRoutes(),
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([])),
      },
    })

    await t.ok(["import", "out"])

    const upload = t.requests.find((r) =>
      r.url.endsWith(`/projects/${PROJECT_ID}/assets`)
    )
    expect(await body(upload!)).toMatchObject({ alt: "The spring menu" })
    // No separate update to set it.
    expect(t.requests.filter((r) => r.method === "PATCH")).toHaveLength(0)
  })

  it("uploads a file straight to storage, then completes it", async () => {
    let stored: Uint8Array | undefined
    const t = testRuntime({
      files: { "cover.png": new Uint8Array([1, 2, 3]) },
      routes: uploadRoutes(async (request) => {
        stored = new Uint8Array(await request.arrayBuffer())
        return new Response(null, { status: 200 })
      }),
    })

    await t.ok(["assets", "upload", "cover.png"])

    // The API types it by its name, and the PUT carries that type.
    expect(await body(t.requests[1])).toEqual({
      filename: "cover.png",
      byte_size: 3,
    })
    const put = t.requests.find((r) => r.method === "PUT")!
    expect(put.headers.get("Content-Type")).toBe("image/png")
    expect(put.headers.get("Authorization")).toBeNull()
    expect(Array.from(stored!)).toEqual([1, 2, 3])
    expect(t.out().trim()).toBe("ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T")
  })

  it("leaves a file's type to the API, unless --content-type says", async () => {
    const t = testRuntime({
      files: {
        "Clip.MOV": new Uint8Array([1]),
        "notes.unknownext": new Uint8Array([2]),
      },
      routes: uploadRoutes(),
    })

    await t.ok(["assets", "upload", "Clip.MOV", "notes.unknownext"])
    await t.ok([
      "assets",
      "upload",
      "notes.unknownext",
      "--content-type",
      "text/plain",
    ])
    const starts = t.requests.filter(
      (r) => r.method === "POST" && r.url.endsWith("/assets")
    )
    const types = await Promise.all(
      starts.map(async (r) => (await body(r)).content_type)
    )
    // The API types the first two by their names.
    expect(types).toEqual([undefined, undefined, "text/plain"])
  })

  it("uploads a file with its alt text", async () => {
    const t = testRuntime({
      files: { "cover.png": new Uint8Array([1, 2, 3]) },
      routes: uploadRoutes(),
    })

    await t.ok(["assets", "upload", "cover.png", "--alt", "A harbour"])
    expect(await body(t.requests[1])).toMatchObject({ alt: "A harbour" })
  })

  it("reports storage that is down or refuses the bytes", async () => {
    const storage = (put: Handler) =>
      testRuntime({
        files: { "cover.png": new Uint8Array([1, 2, 3]) },
        routes: uploadRoutes(put),
      })
    const completed = (upload: ReturnType<typeof storage>) =>
      upload.requests.some(
        (r) =>
          `${r.method} ${new URL(r.url).pathname}` ===
          `POST /v1/assets/${asset().id}/complete`
      )

    const down = storage(() => {
      throw new TypeError("fetch failed")
    })
    expect(
      await withoutWaiting(() =>
        run(["assets", "upload", "cover.png"], down.runtime)
      )
    ).toBe(ExitCode.Network)
    expect(down.err()).toContain("Could not reach storage; retrying")
    expect(down.err()).toContain("Could not reach storage: fetch failed")
    expect(completed(down)).toBe(false)

    const refused = storage(() => new Response("denied", { status: 403 }))
    expect(
      await run(["--json", "assets", "upload", "cover.png"], refused.runtime)
    ).toBe(ExitCode.ApiError)
    expect(JSON.parse(refused.err()).error.type).toBe("upload_failed")
    expect(completed(refused)).toBe(false)
  })

  // Tools run some dotfiles from the current directory (.pnpmfile.cjs).
  it("saves a dotfile under the asset's ID", async () => {
    const dotfile = { ...asset("ready"), filename: ".pnpmfile.cjs" }
    const t = testRuntime({
      routes: {
        "GET /v1/assets/ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
          contractResponse("assets_get", dotfile),
        "GET /original": () => new Response(new Uint8Array([1])),
      },
    })

    await t.ok(["assets", "download", dotfile.id])
    expect(Object.keys(t.written)).toEqual([`${dotfile.id}.pnpmfile.cjs`])
  })

  it("reports storage that is down or stalls as a network error", async () => {
    const download = (file: Handler) =>
      testRuntime({
        routes: {
          "GET /v1/assets/ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
            contractResponse("assets_get", asset("ready")),
          "GET /original": file,
        },
      })
    const argv = ["--json", "assets", "download", asset().id]

    const down = download(() => {
      throw new TypeError("fetch failed")
    })
    expect(await run(argv, down.runtime)).toBe(ExitCode.Network)
    expect(JSON.parse(down.err()).error).toEqual({
      type: "network_error",
      message: "Could not reach storage: fetch failed",
    })

    fakeTimeouts()
    // Headers, then a body that never ends: as fetch does, reading it
    // fails with the reason once the signal aborts.
    const stalled = download(
      (request) =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([1]))
              request.signal.addEventListener("abort", () =>
                controller.error(request.signal.reason)
              )
            },
          })
        )
    )
    expect(await withoutWaiting(() => run(argv, stalled.runtime))).toBe(
      ExitCode.Network
    )
    expect(JSON.parse(stalled.err()).error).toEqual({
      type: "network_error",
      message: "Could not reach storage: The download timed out after 60000 ms",
    })
    expect(stalled.written).toEqual({})
  })

  it("has nothing to download for an upload never completed", async () => {
    const pending = asset("pending")
    const t = testRuntime({
      routes: {
        "GET /v1/assets/ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
          contractResponse("assets_get", pending),
      },
    })

    expect(
      await run(["--json", "assets", "download", pending.id], t.runtime)
    ).toBe(ExitCode.ApiError)
    expect(JSON.parse(t.err()).error.type).toBe("not_uploaded")
    expect(t.written).toEqual({})
  })

  it("never replaces an existing file without --force, and prints names without escape codes", async () => {
    const named = {
      ...asset("ready"),
      filename: "cover\u001b]0;pwned\u0007.png",
    }
    const download = () =>
      testRuntime({
        files: { "cover]0;pwned.png": "mine" },
        routes: {
          "GET /v1/assets/ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
            contractResponse("assets_get", {
              ...named,
              filename: "cover]0;pwned.png",
            }),
          "GET /original": () => new Response(new Uint8Array([1, 2, 3])),
        },
      })

    const refused = download()
    expect(await run(["assets", "download", named.id], refused.runtime)).toBe(
      ExitCode.Usage
    )
    expect(refused.err()).toContain("already exists; pass --force")
    expect(refused.written).toEqual({})

    const forced = download()
    await forced.ok(["assets", "download", named.id, "--force"])
    expect(
      Array.from(forced.written["cover]0;pwned.png"] as Uint8Array)
    ).toEqual([1, 2, 3])

    const shown = testRuntime({
      routes: {
        "GET /v1/assets/ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
          contractResponse("assets_get", named),
      },
    })
    await shown.ok(["assets", "get", named.id])
    expect(shown.out()).toContain("cover]0;pwned.png")
    expect(shown.out()).not.toContain("\u001b")
    expect(shown.out()).not.toContain("\u0007")
  })

  it.each([
    ["image/png", 2000, 1125, true],
    ["video/mp4", 1280, 720, true],
    ["video/mp4", 2000, 1125, false],
    ["video/mp4", 1125, 2000, false],
  ])(
    "shows the pixels of %s at %i×%i: %s",
    async (content_type, width, height, shown) => {
      const t = testRuntime({
        routes: {
          "GET /v1/assets/ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
            contractResponse("assets_get", {
              ...asset(),
              content_type,
              width,
              height,
            }),
        },
      })

      await t.ok(["assets", "get", asset().id])
      expect(t.out().includes(`${width}×${height}`)).toBe(shown)
    }
  )

  it.each([
    [4_502, "0:05"],
    [82_300, "1:22"],
    [3_723_000, "1:02:03"],
    [null, undefined],
  ])("shows a video %s ms long as %s", async (duration_ms, shown) => {
    const t = testRuntime({
      routes: {
        "GET /v1/assets/ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
          contractResponse("assets_get", {
            ...asset(),
            content_type: "video/mp4",
            duration_ms,
          }),
      },
    })

    await t.ok(["assets", "get", asset().id])
    expect(/^length:\s+(\S+)$/m.exec(t.out())?.[1]).toBe(shown)
  })

  it("prints image URLs for the requested options, with no request for them", async () => {
    const image = "https://images.test/plain/p1/a1"
    const t = testRuntime({
      routes: {
        "GET /v1/assets/ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T": () =>
          contractResponse("assets_get", { ...asset(), image_url: image }),
      },
    })

    await t.ok([
      "assets",
      "url",
      "ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
      "--width",
      "800",
      "--height",
      "600",
      "--fit",
      "cover",
      "--format",
      "webp",
    ])
    expect(t.out().trim()).toBe(
      "https://images.test/rs:fill:800:600/plain/p1/a1@webp"
    )
    expect(t.requests).toHaveLength(1)
  })
})

const auditEvent = {
  id: "evt_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
  object: "event",
  organization_id: "org_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
  project: { id: PROJECT_ID, name: "Website" },
  type: "record.published",
  resource: {
    type: "record",
    id: "rec_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    title: "Refunds",
  },
  actor: {
    type: "user",
    id: "usr_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    name: "Ada",
  },
  via: "ui",
  metadata: { revision: 2 },
  note: null,
  request_id: null,
  created_at: NOW,
}

describe("audit", () => {
  it("lists the project's audit events with filters", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/audit-events`]: () =>
          contractResponse("audit_events_list", {
            data: [auditEvent],
            meta: { next_cursor: null, has_more: false },
          }),
      },
    })

    await t.ok([
      "audit",
      "--type",
      "record.*",
      "--since",
      "2026-09-01T00:00:00Z",
      "--limit",
      "5",
    ])

    const url = new URL(t.requests[1].url)
    expect(url.searchParams.get("filter[type]")).toBe("record.*")
    expect(url.searchParams.get("filter[created_at][gte]")).toBe(
      "2026-09-01T00:00:00Z"
    )
    expect(url.searchParams.has("filter[created_at][lt]")).toBe(false)
    expect(url.searchParams.get("limit")).toBe("5")
    expect(t.out()).toMatch(/Ada\s+ui\s+record\.published/)
  })
})

describe("drafts", () => {
  it("starts a record's draft, lists it and merges it", async () => {
    const started = draft({ title: "Hello again" })
    const t = testRuntime({
      routes: {
        [`POST /v1/records/${REC_A}/drafts`]: () =>
          contractResponse("drafts_create", started, { status: 201 }),
        [`GET /v1/records/${REC_A}/drafts`]: () =>
          contractResponse("record_drafts_list", {
            data: [started],
            meta: { next_cursor: null, has_more: false },
          }),
        [`POST /v1/drafts/${DRF_A}/merge`]: () =>
          contractResponse(
            "drafts_merge",
            record(REC_A, { title: "Hello again" }, { revision: 3 })
          ),
      },
    })

    await t.ok([
      "--note",
      "Typo",
      "drafts",
      "create",
      REC_A,
      "--set",
      "title=Hello again",
    ])
    expect(await body(t.requests[0])).toEqual({
      data: { title: "Hello again" },
    })
    expect(t.out()).toContain(
      `Started ${DRF_A} for ${REC_A} (changes title). Merge it with: nohead drafts merge ${DRF_A}`
    )

    await t.ok(["drafts", "list", "--record", REC_A])
    expect(t.out()).toMatch(new RegExp(`${DRF_A}\\s+${REC_A}\\s+1\\s+title`))

    await t.ok(["--note", "Typo", "drafts", "merge", DRF_A])
    // A merge makes the record's revision, so it carries the note.
    expect(t.requests[2].headers.get("Nohead-Change-Note")).toBe("Typo")
    expect(t.out()).toContain(`Merged ${DRF_A} into ${REC_A} (revision 3)`)
  })

  it("starts a draft from an earlier revision without data", async () => {
    const t = testRuntime({
      routes: {
        [`POST /v1/records/${REC_A}/drafts`]: () =>
          contractResponse("drafts_create", draft({ title: "Old" }), {
            status: 201,
          }),
      },
    })

    await t.ok(["drafts", "create", REC_A, "--from-revision", "1"])
    expect(await body(t.requests[0])).toEqual({ from_revision: 1 })
  })

  it("updates a draft at a revision, and schedules its merge", async () => {
    const t = testRuntime({
      routes: {
        [`PATCH /v1/drafts/${DRF_A}`]: () =>
          contractResponse(
            "drafts_update",
            draft({ title: "Hello" }, { revision: 2 })
          ),
        [`PUT /v1/drafts/${DRF_A}/schedule`]: async (request) =>
          contractResponse(
            "drafts_schedule",
            draft(
              { title: "Hello" },
              {
                schedule: {
                  merge_at: (await body(request)).merge_at,
                  last_error: null,
                },
              }
            )
          ),
        [`DELETE /v1/drafts/${DRF_A}/schedule`]: () =>
          contractResponse("drafts_unschedule", draft({ title: "Hello" })),
      },
    })

    await t.ok([
      "drafts",
      "update",
      DRF_A,
      "--set",
      "title=Hello",
      "--if-revision",
      "1",
    ])
    expect(t.requests[0].headers.get("If-Match")).toBe('"1"')
    expect(t.out()).toContain(`Updated ${DRF_A} (revision 2)`)

    await t.ok(["drafts", "schedule", DRF_A, "--merge-at", "+2h"])
    expect(await body(t.requests[1])).toEqual({
      merge_at: "2026-09-27T14:00:00.000Z",
    })
    expect(t.out()).toContain(`${DRF_A} merges at 2026-09-27T14:00:00.000Z`)

    await t.ok(["drafts", "unschedule", DRF_A])
    expect(t.requests[2].method).toBe("DELETE")
  })
})

describe("records bulk", () => {
  const bulkResult = (
    action: string,
    results: { id: string; ok: boolean; changed?: boolean }[]
  ) =>
    contractResponse("records_bulk", {
      object: "record_batch",
      action,
      succeeded: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results: results.map((r) =>
        r.ok
          ? {
              id: r.id,
              status: "succeeded",
              changed: r.changed ?? true,
              record: record(r.id, { title: "T" }),
            }
          : {
              id: r.id,
              status: "failed",
              error: { type: "not_found", message: "Record not found" },
            }
      ),
    })

  it.each([
    {
      action: "publish",
      selection: ["--status", "unpublished"],
      filter: { "filter[published_at][exists]": "false" },
    },
    {
      action: "restore",
      selection: ["--deleted"],
      filter: { "filter[deleted]": "true" },
    },
    { action: "delete", selection: ["--every"], filter: {} },
  ])(
    "selects records with $selection.0 and applies the action",
    async ({ action, selection, filter }) => {
      const t = testRuntime({
        routes: {
          "GET /v1/collections/posts/records": () =>
            contractResponse(
              "records_list",
              page([
                record(REC_A, { title: "One" }),
                record(REC_B, { title: "Two" }),
              ])
            ),
          "POST /v1/collections/posts/record-batches": () =>
            bulkResult(action, [
              { id: REC_A, ok: true },
              { id: REC_B, ok: true, changed: false },
            ]),
        },
      })

      await t.ok(["records", "bulk", action, "posts", ...selection])
      const query = new URL(t.requests[0].url).searchParams
      expect(
        Object.fromEntries(
          [...query].filter(([key]) => key.startsWith("filter["))
        )
      ).toEqual(filter)
      expect(await body(t.requests[1])).toEqual({
        action,
        record_ids: [REC_A, REC_B],
      })
      expect(t.out()).toContain(`${action}: 1 changed, 1 unchanged, 0 failed`)
    }
  )

  it("sends update data and fails when any record fails", async () => {
    const t = testRuntime({
      routes: {
        "POST /v1/collections/posts/record-batches": () =>
          bulkResult("update", [
            { id: REC_A, ok: true },
            { id: "rec_missing", ok: false },
          ]),
      },
    })

    expect(
      await run(
        [
          "records",
          "bulk",
          "update",
          "posts",
          REC_A,
          "rec_missing",
          "--set",
          "category=news",
        ],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)
    expect(await body(t.requests[0])).toEqual({
      action: "update",
      record_ids: [REC_A, "rec_missing"],
      data: { category: "news" },
    })
    expect(t.out()).toContain("rec_missing: Record not found")
  })

  // A batch holds 10 MB of records; the API fails the ones past that.
  describe("with records too large for one batch", () => {
    const REC_C = REC_A.replace(/.$/, "C")
    const failed = (id: string, field: string) => ({
      id,
      status: "failed",
      error: {
        type: "validation_error",
        message: `Too large: ${field}`,
        details: [{ field, code: "too_large", message: "too large" }],
      },
    })
    /** Publishes as many of a request's records as `fits`; `refused` never fit. */
    const publishing = (fits: number, refused: string[] = []) =>
      testRuntime({
        routes: {
          "POST /v1/collections/posts/record-batches": async (request) => {
            const { record_ids } = (await request.json()) as {
              record_ids: string[]
            }
            const results = record_ids.map((id, n) =>
              refused.includes(id)
                ? failed(id, "data")
                : n < fits
                  ? {
                      id,
                      status: "succeeded",
                      changed: true,
                      record: record(id, { title: "T" }),
                    }
                  : failed(id, "record_ids")
            )
            const succeeded = results.filter(
              (r) => r.status === "succeeded"
            ).length
            return contractResponse("records_bulk", {
              object: "record_batch",
              action: "publish",
              succeeded,
              failed: results.length - succeeded,
              results,
            })
          },
        },
      })
    const publish = ["records", "bulk", "publish", "posts", REC_A, REC_B, REC_C]
    const sent = async (t: ReturnType<typeof publishing>) =>
      Promise.all(
        t.requests.map(
          async (r) => ((await body(r)) as { record_ids: string[] }).record_ids
        )
      )

    it("sends them again until all are changed, each with its own key", async () => {
      const t = publishing(1)

      await t.ok(["--json", "--idempotency-key", "deploy-42", ...publish])

      expect(await sent(t)).toEqual([
        [REC_A, REC_B, REC_C],
        [REC_B, REC_C],
        [REC_C],
      ])
      expect(t.requests.map((r) => r.headers.get("Idempotency-Key"))).toEqual([
        "deploy-42:0",
        "deploy-42:1",
        "deploy-42:2",
      ])
      const result = JSON.parse(t.out())
      expect(result).toMatchObject({ succeeded: 3, failed: 0 })
      expect(result.results.map((r: { id: string }) => r.id)).toEqual([
        REC_A,
        REC_B,
        REC_C,
      ])
    })

    it("stops when a batch gets no further", async () => {
      const t = publishing(0)

      expect(await run(publish, t.runtime)).toBe(ExitCode.ApiError)
      expect(t.requests).toHaveLength(1)
      expect(t.out()).toContain("0 changed, 0 unchanged, 3 failed")
    })

    it("doesn't send a record that is too large itself again", async () => {
      const t = publishing(3, [REC_B])

      expect(await run(publish, t.runtime)).toBe(ExitCode.ApiError)
      expect(t.requests).toHaveLength(1)
      expect(t.out()).toContain(`${REC_B}: Too large: data`)
    })
  })
})

describe("rate limits", () => {
  const limited = (retryAfter: number) =>
    contractResponse(
      "me_get",
      {
        error: {
          type: "rate_limited",
          message: `Too many requests; retry in ${retryAfter} seconds`,
          request_id: "req_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
        },
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(retryAfter),
          "RateLimit-Limit": "600",
          "RateLimit-Remaining": "0",
          "RateLimit-Reset": String(retryAfter),
        },
      }
    )

  it("waits out 429s and retries", async () => {
    let calls = 0
    const t = testRuntime({
      routes: { "GET /v1/me": () => (++calls < 3 ? limited(2) : me()) },
    })

    await withoutWaiting(() => t.ok(["whoami"]))
    expect(t.requests).toHaveLength(3)
    expect(t.err()).toContain("Rate limited; retrying in 2s")
  })

  // How many attempts, and which waits are too long, is the SDK's (its
  // retries tests); the CLI reports what it gave up on.
  it("reports the 429 it gave up on", async () => {
    const t = testRuntime({ routes: { "GET /v1/me": () => limited(1) } })
    expect(await withoutWaiting(() => run(["whoami"], t.runtime))).toBe(
      ExitCode.ApiError
    )
    expect(t.err()).toContain("Too many requests")
  })
})

describe("transient failures", () => {
  it("retries after network errors and 5xx, and says so", async () => {
    let calls = 0
    const t = testRuntime({
      routes: {
        "GET /v1/me": () => {
          calls++
          if (calls === 1) throw new TypeError("fetch failed")
          if (calls === 2) return raw(new Response("", { status: 503 }))
          return me()
        },
      },
    })

    await withoutWaiting(() => t.ok(["whoami"]))
    expect(calls).toBe(3)
    expect(t.err()).toContain("Could not reach the API; retrying")
    expect(t.err()).toContain("API unavailable (HTTP 503); retrying")
  })

  // Repeated writes keep their Idempotency-Key: the SDK's retries tests.
  it("gives up with exit code 3, and says nothing else with --json", async () => {
    const down = testRuntime({
      routes: {
        "GET /v1/me": () => {
          throw new TypeError("fetch failed")
        },
      },
    })
    expect(
      await withoutWaiting(() => run(["--json", "whoami"], down.runtime))
    ).toBe(ExitCode.Network)
    expect(JSON.parse(down.err()).error.type).toBe("network_error")
  })

  it("gives up on an API that never answers with exit code 3", async () => {
    // The SDK's per-attempt timeout; the CLI has no timeout option to
    // shorten it instead.
    fakeTimeouts()
    const hanging = testRuntime({
      routes: {
        // As fetch does: rejects with the reason once the signal aborts.
        "GET /v1/me": (request) =>
          new Promise((_, reject) =>
            request.signal.addEventListener("abort", () =>
              reject(request.signal.reason as Error)
            )
          ),
      },
    })

    expect(
      await withoutWaiting(() => run(["--json", "whoami"], hanging.runtime))
    ).toBe(ExitCode.Network)
    // How many attempts, the timeout and its wording are the SDK's.
    const { error } = JSON.parse(hanging.err())
    expect(error.type).toBe("network_error")
    expect(error.message).toMatch(/^Could not reach the API: .*timed out/)
  })
})

describe("unexpected errors", () => {
  it("reports an error body that is not the API's by its status", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": () =>
          raw(
            new Response("<h1>Not Found</h1>", {
              status: 404,
              headers: { "Content-Type": "text/html" },
            })
          ),
      },
    })

    expect(await run(["--json", "whoami"], t.runtime)).toBe(ExitCode.ApiError)
    expect(JSON.parse(t.err()).error).toEqual({
      type: "internal_error",
      message: "Unexpected API response (HTTP 404)",
    })
  })

  // Node's errors name the file (code and path); cli.ts reports them.
  it("reports a file it cannot write as a usage error", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/records": () =>
          contractResponse("records_list", page([])),
      },
    })
    t.runtime.writeFile = async (path) => {
      throw Object.assign(
        new Error(`EACCES: permission denied, open '${path}'`),
        { code: "EACCES", path }
      )
    }

    expect(
      await run(
        ["records", "export", "posts", "--output", "/backup.jsonl"],
        t.runtime
      )
    ).toBe(ExitCode.Usage)
    expect(t.err()).toContain(
      "/backup.jsonl: EACCES: permission denied, open '/backup.jsonl'"
    )
  })

  it("reports them in the usual shape with exit code 4", async () => {
    const t = testRuntime()
    t.runtime.readStdin = async () => {
      throw new RangeError("stdin exploded")
    }

    expect(await run(["--json", "login"], t.runtime)).toBe(ExitCode.Internal)
    expect(JSON.parse(t.err()).error).toEqual({
      type: "internal_error",
      message: "Unexpected error: stdin exploded",
    })
  })
})

describe("export", () => {
  it("leaves a renamed field's old keys out of the records and drafts", async () => {
    const renamed = collection({
      fields: [
        field({
          key: "headline",
          type: "text",
          aliases: [{ key: "title", expires_at: NOW }],
        }),
      ],
    })
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([renamed])),
        [`GET /v1/collections/${COLLECTION_ID}/records`]: () =>
          contractResponse(
            "records_list",
            page([record(REC_A, { headline: "Hi", title: "Hi" })])
          ),
        [`GET /v1/collections/${COLLECTION_ID}/drafts`]: () =>
          contractResponse("drafts_list", {
            data: [
              draft(
                { headline: "Hello", title: "Hello" },
                { changed_fields: ["headline"] }
              ),
            ],
            meta: { next_cursor: null, has_more: false },
          }),
        [`GET /v1/projects/${PROJECT_ID}/assets`]: () =>
          contractResponse("assets_list", page([])),
      },
    })

    await t.ok(["export", "--output", "out"])
    const [exported] = t.text("out/records/posts.jsonl").trim().split("\n")
    expect(JSON.parse(exported).data).toEqual({ headline: "Hi" })
    const [pending] = t.text("out/drafts/posts.jsonl").trim().split("\n")
    expect(JSON.parse(pending).data).toEqual({ headline: "Hello" })
    expect(JSON.parse(t.text("out/manifest.json")).collections).toEqual([
      { slug: "posts", records: 1, drafts: 1 },
    ])
  })

  it("downloads every asset's file with --include-files", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([])),
        [`GET /v1/projects/${PROJECT_ID}/assets`]: () =>
          contractResponse("assets_list", page([asset("ready")])),
        "GET /original": () => new Response(new Uint8Array([1, 2, 3])),
      },
    })

    await t.ok(["export", "--output", "out", "--include-files"])
    expect(
      Array.from(t.written[`out/assets/${asset().id}`] as Uint8Array)
    ).toEqual([1, 2, 3])
    expect(JSON.parse(t.text("out/manifest.json"))).toMatchObject({
      exported_at: NOW,
      assets: 1,
    })
  })

  it("exports without what a key can't read, and says so in the manifest", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([collection()])),
        [`GET /v1/collections/${COLLECTION_ID}/records`]: () =>
          contractResponse("records_list", page([record(REC_A, {})])),
        [`GET /v1/collections/${COLLECTION_ID}/drafts`]: () =>
          refused("drafts_list", "Published-only API keys cannot read drafts"),
        [`GET /v1/projects/${PROJECT_ID}/assets`]: () =>
          refused(
            "assets_list",
            "The API key is missing the assets:read scope"
          ),
      },
    })

    await t.ok(["--json", "export", "--output", "out"])
    const manifest = JSON.parse(t.text("out/manifest.json"))
    expect(manifest).toMatchObject({
      collections: [{ slug: "posts", records: 1 }],
      skipped: {
        drafts: "Published-only API keys cannot read drafts",
        assets: "The API key is missing the assets:read scope",
      },
    })
    expect(manifest.collections[0]).not.toHaveProperty("drafts")
    expect(JSON.parse(t.out())).toEqual(manifest)
    expect(t.err()).toBe("")
    expect(Object.keys(t.written).some((p) => p.includes("drafts/"))).toBe(
      false
    )

    // Without --json, a person reads it on stderr.
    await t.ok(["export", "--output", "again"])
    expect(t.err().split("\n")).toEqual(
      expect.arrayContaining([
        "Skipped drafts: Published-only API keys cannot read drafts",
        "Skipped assets: The API key is missing the assets:read scope",
      ])
    )
  })

  // Progress goes to stderr for people; a script reading --json gets one
  // document there, the error.
  it("with --json, leaves only the error on stderr when it fails", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([collection()])),
        [`GET /v1/collections/${COLLECTION_ID}/records`]: () =>
          contractResponse("records_list", page([record(REC_A, {})])),
        [`GET /v1/collections/${COLLECTION_ID}/drafts`]: () =>
          refused("drafts_list", "Published-only API keys cannot read drafts"),
        [`GET /v1/projects/${PROJECT_ID}/assets`]: () =>
          refused(
            "assets_list",
            "The API key is missing the assets:read scope"
          ),
      },
    })

    expect(
      await run(
        ["--json", "export", "--output", "out", "--include-files"],
        t.runtime
      )
    ).toBe(ExitCode.ApiError)
    expect(JSON.parse(t.err())).toMatchObject({
      error: { message: "The API key is missing the assets:read scope" },
    })
  })

  // Paths come from the API's slugs and IDs: a hostile or compromised API
  // must not write outside the export (e.g. over ~/.zshrc).
  it("refuses a slug that is not safe as a file name, before writing it", async () => {
    // Raw: a hostile API is not bound by the contract.
    const hostile = () =>
      raw(Response.json(page([collection({ slug: "../../.zshrc" })])))
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: hostile,
        [`GET /v1/collections/${COLLECTION_ID}/records`]: () =>
          contractResponse("records_list", page([])),
      },
    })

    expect(await run(["--json", "export", "--output", "out"], t.runtime)).toBe(
      ExitCode.ApiError
    )
    expect(JSON.parse(t.err()).error.message).toContain(
      "not safe as a file name"
    )
    expect(
      Object.keys(t.written).filter((path) => path.includes(".."))
    ).toEqual([])
  })
})

// A terminal may act on 8-bit CSI or OSC from API content (clear the screen,
// set the title); JSON and YAML escape only C0 on their own.
describe("C1 controls in output", () => {
  const hostile = "a\u009b2Jb\u0085c\u007fd"

  it("escapes them in --json and JSON Lines, keeping the value", async () => {
    const rows = [record(REC_A, { title: hostile })]
    const t = testRuntime({
      routes: {
        "GET /v1/collections/posts/records": () =>
          contractResponse("records_list", page(rows)),
      },
    })

    await t.ok(["records", "export", "posts"])
    await t.ok(["--json", "records", "list", "posts"])

    expect(t.out()).not.toMatch(/[\u007f-\u009f]/)
    expect(t.out()).toContain("\\u009b")
    expect(JSON.parse(t.out().split("\n")[0]).data.title).toBe(hostile)
  })

  it("escapes them in schema YAML, keeping the value", () => {
    const yaml = toYaml([
      {
        slug: "posts",
        name: hostile,
        description: null,
        public_search: false,
        fields: [],
      },
    ])

    expect(yaml).not.toMatch(/[\u007f-\u009f]/)
    expect(fromYaml(yaml, "schema.yaml")[0].name).toBe(hostile)
  })
})

describe("import", () => {
  it("checks the whole export before writing anything", async () => {
    const t = testRuntime({
      files: {
        "out/manifest.json": exportManifest({
          collections: [
            { slug: "posts", records: 2, drafts: 2 },
            { slug: "pages", records: 1 },
          ],
        }),
        "out/schema.yaml":
          "collections:\n  posts:\n    fields:\n      title: text\n",
        "out/records/posts.jsonl": `${JSON.stringify(record(REC_A, { title: "Hi" }))}\n{broken\n`,
        "out/drafts/posts.jsonl": `${JSON.stringify({ id: DRF_A, data: {} })}\n${JSON.stringify(draft({ title: "Hey" }, { record_id: REC_B }))}\n`,
      },
    })

    expect(await run(["--json", "import", "out"], t.runtime)).toBe(
      ExitCode.Usage
    )
    const { error } = JSON.parse(t.err())
    expect(error.message).toContain("nothing was imported")
    expect(error.details.map((d: { message: string }) => d.message)).toEqual([
      expect.stringContaining("records/posts.jsonl line 2"),
      "records/posts.jsonl has 1 record; manifest.json says 2",
      "drafts/posts.jsonl line 1 is not a draft (no id, record_id, data or changed_fields)",
      "drafts/posts.jsonl has 1 draft; manifest.json says 2",
      `drafts/posts.jsonl: ${DRF_A} is for ${REC_B}, which is not in records/posts.jsonl`,
      "pages is in manifest.json but not in schema.yaml",
    ])
    expect(t.requests).toHaveLength(0)
  })

  const NOT_A_COLLECTION =
    "Collection 1 in manifest.json is not a collection (a slug, and records and drafts counts)"
  const NO_PROJECT = "manifest.json's project_id is not a project ID (prj_...)"
  it.each([
    {
      damage: "collections that are not a list",
      manifest: { collections: { posts: 1 } },
      problems: ["manifest.json has no list of collections"],
    },
    {
      damage: "no project ID",
      manifest: { project_id: undefined },
      problems: [NO_PROJECT],
    },
    {
      // It goes into the import's idempotency keys.
      damage: "a project ID that isn't one",
      manifest: { project_id: "prj_1\n2" },
      problems: [NO_PROJECT],
    },
    {
      damage: "a collection that is not an object",
      manifest: { collections: [null] },
      problems: [NOT_A_COLLECTION],
    },
    {
      damage: "a collection without its records count",
      manifest: { collections: [{ slug: "posts" }] },
      problems: [NOT_A_COLLECTION],
    },
    {
      damage: "a negative records count",
      manifest: { collections: [{ slug: "posts", records: -1 }] },
      problems: [NOT_A_COLLECTION],
    },
    {
      damage: "a drafts count that isn't a number",
      manifest: { collections: [{ slug: "posts", records: 0, drafts: "1" }] },
      problems: [NOT_A_COLLECTION],
    },
    {
      damage: "a collection twice",
      manifest: {
        collections: [
          { slug: "posts", records: 0 },
          { slug: "posts", records: 0 },
        ],
      },
      problems: ["posts is in manifest.json twice"],
    },
    {
      // IDs go into the import's idempotency keys too.
      damage: "a record ID with a space in its records",
      manifest: { collections: [{ slug: "posts", records: 0 }] },
      records: `${JSON.stringify(record("rec 1", {}))}\n`,
      problems: ["records/posts.jsonl line 1 is not a record (no id or data)"],
    },
    {
      // All at once, in one run.
      damage: "no project ID and a damaged collection",
      manifest: { project_id: undefined, collections: [null] },
      problems: [NO_PROJECT, NOT_A_COLLECTION],
    },
  ])(
    "refuses a manifest with $damage as damaged",
    async ({ manifest, records = "", problems }) => {
      const t = testRuntime({
        files: {
          "out/manifest.json": exportManifest(manifest),
          "out/schema.yaml":
            "collections:\n  posts:\n    fields:\n      title: text\n",
          "out/records/posts.jsonl": records,
        },
      })

      expect(await run(["--json", "import", "out"], t.runtime)).toBe(
        ExitCode.Usage
      )
      const { error } = JSON.parse(t.err())
      expect(error.message).toContain("nothing was imported")
      expect(error.details).toEqual(
        problems.map((message) => ({ code: "invalid_export", message }))
      )
      expect(t.requests).toHaveLength(0)
    }
  )

  it("creates a published record with no relations published, in one request", async () => {
    const t = testRuntime({
      files: {
        "out/manifest.json": exportManifest({
          project_id: "prj_01J9ZQ3F8X5W2K7M4N6P0R1OLD",
          collections: [{ slug: "posts", records: 2 }],
        }),
        "out/schema.yaml":
          "collections:\n  posts:\n    name: Posts\n    fields:\n      title:\n        name: title\n        type: text\n        required: true\n",
        "out/records/posts.jsonl": `${JSON.stringify(record(REC_A, { title: "Live" }, { published_at: NOW }))}\n${JSON.stringify(record(REC_B, { title: "Draft" }))}\n`,
      },
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([collection()])),
        [`POST /v1/collections/${COLLECTION_ID}/records`]: async (request) => {
          const { data, publish } = await body(request)
          return contractResponse(
            "records_create",
            record(
              data.title === "Live" ? REC_A : REC_B,
              data,
              publish ? { published_at: NOW, revision: 2 } : {}
            ),
            { status: 201 }
          )
        },
      },
    })

    await t.ok(["import", "out"])

    const creates = await Promise.all(
      t.requests.filter((r) => r.method === "POST").map((r) => body(r))
    )
    expect(creates).toEqual([
      { data: { title: "Live" }, publish: true },
      { data: { title: "Draft" } },
    ])
    expect(t.requests.some((r) => r.url.endsWith("/publication"))).toBe(false)
    expect(t.out()).toContain(
      "Imported 2 records into 1 collection (0 with relations, 1 published), 0 drafts and 0 files."
    )
  })

  it("creates relation targets first and sets a required relation on create", async () => {
    const PEOPLE_ID = "col_01J9ZQ3F8X5W2K7M4N6P0PEOPL"
    const PERSON = "rec_01J9ZQ3F8X5W2K7M4N6P0PERSN"
    const NEW_PERSON = "rec_01J9ZQ3F8X5W2K7M4N6P0NEWPR"
    const posts = collection({
      fields: [
        field({ key: "title", required: true }),
        field({
          key: "author",
          type: "relation",
          required: true,
          configuration: { target_collection_id: PEOPLE_ID },
        }),
      ],
    })
    const people = collection({
      id: PEOPLE_ID,
      name: "People",
      slug: "people",
      fields: [
        field({ key: "name", required: true, collection_id: PEOPLE_ID }),
      ],
    })
    const t = testRuntime({
      files: {
        "out/manifest.json": exportManifest({
          project_id: "prj_01J9ZQ3F8X5W2K7M4N6P0R1OLD",
          // Posts first, as an export may list them.
          collections: [
            { slug: "posts", records: 1 },
            { slug: "people", records: 1 },
          ],
        }),
        "out/schema.yaml":
          "collections:\n  posts:\n    name: Posts\n    fields:\n      title:\n        name: title\n        type: text\n        required: true\n      author:\n        name: author\n        type: relation\n        collection: people\n        required: true\n  people:\n    name: People\n    fields:\n      name:\n        name: name\n        type: text\n        required: true\n",
        "out/records/posts.jsonl": `${JSON.stringify(record(REC_A, { title: "Hi", author: PERSON }, { published_at: NOW }))}\n`,
        "out/records/people.jsonl": `${JSON.stringify(record(PERSON, { name: "Leela" }, { published_at: NOW, collection: "people", collection_id: PEOPLE_ID }))}\n`,
      },
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([posts, people])),
        [`POST /v1/collections/${PEOPLE_ID}/records`]: async (request) =>
          contractResponse(
            "records_create",
            record(NEW_PERSON, (await body(request)).data, {
              published_at: NOW,
              collection: "people",
              collection_id: PEOPLE_ID,
            }),
            { status: 201 }
          ),
        [`POST /v1/collections/${COLLECTION_ID}/records`]: async (request) =>
          contractResponse(
            "records_create",
            record(REC_B, (await body(request)).data, { published_at: NOW }),
            { status: 201 }
          ),
      },
    })

    await t.ok(["import", "out"])

    const creates = await Promise.all(
      t.requests
        .filter((r) => r.method === "POST")
        .map(async (r) => [new URL(r.url).pathname, await body(r)])
    )
    expect(creates).toEqual([
      [
        `/v1/collections/${PEOPLE_ID}/records`,
        { data: { name: "Leela" }, publish: true },
      ],
      [
        `/v1/collections/${COLLECTION_ID}/records`,
        { data: { title: "Hi", author: NEW_PERSON }, publish: true },
      ],
    ])
    expect(t.requests.some((r) => r.method === "PATCH")).toBe(false)
    expect(t.out()).toContain("(1 with relations, 2 published)")
  })

  it("links a relation to a later record after creating it, then publishes", async () => {
    const posts = collection({
      fields: [
        field({ key: "title", required: true }),
        field({
          key: "parent",
          type: "relation",
          configuration: { target_collection_id: COLLECTION_ID },
        }),
      ],
    })
    const NEW_A = "rec_01J9ZQ3F8X5W2K7M4N6P0NEWAA"
    const NEW_B = "rec_01J9ZQ3F8X5W2K7M4N6P0NEWBB"
    const t = testRuntime({
      files: {
        "out/manifest.json": exportManifest({
          project_id: "prj_01J9ZQ3F8X5W2K7M4N6P0R1OLD",
          collections: [{ slug: "posts", records: 2 }],
        }),
        "out/schema.yaml":
          "collections:\n  posts:\n    name: Posts\n    fields:\n      title:\n        name: title\n        type: text\n        required: true\n      parent:\n        name: parent\n        type: relation\n        collection: posts\n",
        // The child comes first and points at its parent, created after it.
        "out/records/posts.jsonl": `${JSON.stringify(record(REC_A, { title: "Child", parent: REC_B }, { published_at: NOW }))}\n${JSON.stringify(record(REC_B, { title: "Parent", parent: null }, { published_at: NOW }))}\n`,
      },
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([posts])),
        [`POST /v1/collections/${COLLECTION_ID}/records`]: async (request) => {
          const { data, publish } = await body(request)
          return contractResponse(
            "records_create",
            record(data.title === "Child" ? NEW_A : NEW_B, data, {
              published_at: publish ? NOW : null,
            }),
            { status: 201 }
          )
        },
        [`PATCH /v1/records/${NEW_A}`]: async (request) =>
          contractResponse(
            "records_update",
            record(NEW_A, { title: "Child", ...(await body(request)).data })
          ),
        [`POST /v1/records/${NEW_A}/publication`]: () =>
          contractResponse(
            "records_publish",
            record(NEW_A, { title: "Child" }, { published_at: NOW })
          ),
      },
    })

    await t.ok(["import", "out"])

    const writes = await Promise.all(
      t.requests
        .filter((r) => r.method !== "GET")
        .map(async (r) => [
          r.method,
          new URL(r.url).pathname,
          r.url.endsWith("/publication") ? null : await body(r),
        ])
    )
    expect(writes).toEqual([
      [
        "POST",
        `/v1/collections/${COLLECTION_ID}/records`,
        { data: { title: "Child" } },
      ],
      [
        "POST",
        `/v1/collections/${COLLECTION_ID}/records`,
        { data: { title: "Parent", parent: null }, publish: true },
      ],
      ["PATCH", `/v1/records/${NEW_A}`, { data: { parent: NEW_B } }],
      ["POST", `/v1/records/${NEW_A}/publication`, null],
    ])
    expect(t.out()).toContain("(1 with relations, 2 published)")
  })

  it("deletes the copies of the records an --include-deleted export has as deleted, and only those", async () => {
    const REC_C = "rec_01J9ZQ3F8X5W2K7M4N6P0R1S2C"
    const deleted = { deleted_at: NOW, purge_after: NOW }
    // Each copy's ID names its record's title.
    const copies: Record<string, string> = {
      Live: "rec_01J9ZQ3F8X5W2K7M4N6P0NEWAA",
      "Published, then deleted": "rec_01J9ZQ3F8X5W2K7M4N6P0NEWBB",
      Deleted: "rec_01J9ZQ3F8X5W2K7M4N6P0NEWCC",
    }
    const t = testRuntime({
      files: {
        "out/manifest.json": exportManifest({
          project_id: "prj_01J9ZQ3F8X5W2K7M4N6P0R1OLD",
          include_deleted: true,
          collections: [{ slug: "posts", records: 3 }],
        }),
        "out/schema.yaml":
          "collections:\n  posts:\n    name: Posts\n    fields:\n      title:\n        name: title\n        type: text\n        required: true\n",
        "out/records/posts.jsonl": [
          record(REC_A, { title: "Live" }, { published_at: NOW }),
          record(
            REC_B,
            { title: "Published, then deleted" },
            { published_at: NOW, ...deleted }
          ),
          record(REC_C, { title: "Deleted" }, deleted),
        ]
          .map((r) => `${JSON.stringify(r)}\n`)
          .join(""),
      },
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", page([collection()])),
        [`POST /v1/collections/${COLLECTION_ID}/records`]: async (request) => {
          const { data, publish } = await body(request)
          return contractResponse(
            "records_create",
            record(copies[data.title], data, {
              published_at: publish ? NOW : null,
            }),
            { status: 201 }
          )
        },
        ...Object.fromEntries(
          Object.values(copies).flatMap((copy) => [
            [
              `POST /v1/records/${copy}/publication`,
              () =>
                contractResponse(
                  "records_publish",
                  record(copy, {}, { published_at: NOW })
                ),
            ],
            [
              `DELETE /v1/records/${copy}`,
              () =>
                contractResponse("records_delete", record(copy, {}, deleted)),
            ],
          ])
        ),
      },
    })

    await t.ok(["import", "out"])

    const writes = await Promise.all(
      t.requests
        .filter((r) => r.method !== "GET")
        .map(async (r) => [
          r.method,
          new URL(r.url).pathname,
          r.method === "POST" && !r.url.endsWith("/publication")
            ? await body(r)
            : null,
        ])
    )
    // Created first, then published and deleted as exported.
    expect(writes).toEqual([
      [
        "POST",
        `/v1/collections/${COLLECTION_ID}/records`,
        { data: { title: "Live" }, publish: true },
      ],
      [
        "POST",
        `/v1/collections/${COLLECTION_ID}/records`,
        { data: { title: "Published, then deleted" } },
      ],
      [
        "POST",
        `/v1/collections/${COLLECTION_ID}/records`,
        { data: { title: "Deleted" } },
      ],
      [
        "POST",
        `/v1/records/${copies["Published, then deleted"]}/publication`,
        null,
      ],
      ["DELETE", `/v1/records/${copies["Published, then deleted"]}`, null],
      ["DELETE", `/v1/records/${copies.Deleted}`, null],
    ])
  })

  it("refuses asset IDs that would read files outside the export", async () => {
    const t = testRuntime({
      files: {
        "out/manifest.json": exportManifest({
          include_files: true,
        }),
        "out/schema.yaml": "collections: {}\n",
        "out/assets.jsonl": `${JSON.stringify({ id: "../../.ssh/id_ed25519", filename: "x", content_type: "text/plain" })}\n`,
      },
    })

    expect(await run(["import", "out"], t.runtime)).toBe(ExitCode.Usage)
    expect(t.err()).toContain(
      "assets.jsonl line 1 is not an asset (its id is not an asset ID)"
    )
    expect(t.requests).toHaveLength(0)
  })
})

/** A webhook's health before its first delivery attempt. */
const HEALTHY = {
  disabled_reason: null,
  last_attempt_at: null,
  last_status_code: null,
  last_error: null,
  last_succeeded_at: null,
  failing_since: null,
}

const WEBHOOK_ID = "wh_01J9ZQ3F8X5W2K7M4N6P0R1S2T"
const DELIVERY_ID = "whd_01J9ZQ3F8X5W2K7M4N6P0R1S2T"
const webhook = {
  id: WEBHOOK_ID,
  object: "webhook",
  project_id: PROJECT_ID,
  url: "https://example.com/hook",
  description: null,
  event_types: ["record.published"],
  published_only: false,
  enabled: true,
  ...HEALTHY,
  deleted_at: null,
  purge_after: null,
  created_at: NOW,
  updated_at: NOW,
}
const delivery = {
  id: DELIVERY_ID,
  object: "webhook_delivery",
  webhook_id: WEBHOOK_ID,
  event: {
    id: "evt_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    type: "record.published",
    created_at: NOW,
  },
  status: "failed",
  attempts_count: 1,
  last_status_code: 500,
  last_error: null,
  last_attempt_at: NOW,
  next_attempt_at: null,
  succeeded_at: null,
  created_at: NOW,
}

const schemaChange = {
  id: "sch_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
  object: "schema_change",
  collection_id: COLLECTION_ID,
  from_version: 1,
  to_version: 2,
  operation: "add_field",
  payload: {},
  actor: {
    type: "api_key",
    id: "key_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    name: "ci",
  },
  via: "cli",
  note: "Titles",
  request_id: null,
  created_at: NOW,
}

// One request each: what the command sends (checked against the contract by
// the test runtime too), what it prints, and what it prints with --json: the
// response as the API sent it.
describe("commands with a single request", () => {
  const PRODUCTS_ID = "col_01J9ZQ3F8X5W2K7M4N6P0PR0DS"
  const title = field({ key: "title" })
  const webhookCreated = () =>
    contractResponse(
      "webhooks_create",
      { ...webhook, secret: "whsec_c2VjcmV0" },
      { status: 201 }
    )
  const found = (records: ReturnType<typeof record>[]) => ({
    ...page(records),
    meta: { ...page(records).meta, total_estimate: records.length },
  })

  it.each<{
    argv: string[]
    /** "METHOD /path?query" of the command's last request. */
    request: string
    body?: unknown
    response: Handler
    routes?: Record<string, Handler>
    output: string | RegExp
  }>([
    {
      argv: ["collections", "update", "posts", "--name", "Articles"],
      request: "PATCH /v1/collections/posts",
      body: { name: "Articles" },
      response: () =>
        contractResponse(
          "collections_update",
          collection({ name: "Articles" })
        ),
      output: "Updated collection posts (schema v2)",
    },
    {
      argv: ["collections", "update", "posts", "--no-public-search"],
      request: "PATCH /v1/collections/posts",
      body: { public_search: false },
      response: () => contractResponse("collections_update", collection()),
      output: "Updated collection posts (schema v2)",
    },
    {
      argv: ["collections", "update", "posts", "--slug", "articles"],
      request: "PATCH /v1/collections/posts",
      body: { slug: "articles" },
      response: () =>
        contractResponse(
          "collections_update",
          collection({ slug: "articles" })
        ),
      output: "Updated collection articles (schema v2)",
    },
    {
      argv: ["collections", "search-index", "posts"],
      request: "GET /v1/collections/posts/search-index",
      response: () =>
        contractResponse("search_index_get", {
          object: "search_index",
          collection_id: COLLECTION_ID,
          index: "01M481FV9XEG39KB7YDGFQ7VPJ_01M5AP23VCFN28W4QZT9NSQBTC",
          status: "ready",
          documents: 3,
          last_built_at: NOW,
          rebuild_requested_at: null,
        }),
      output: /index:\s+01M481FV9XEG39KB7YDGFQ7VPJ_01M5AP23VCFN28W4QZT9NSQBTC/,
    },
    {
      argv: ["collections", "search-index", "posts", "--rebuild"],
      request: "POST /v1/collections/posts/search-index/rebuild",
      response: () =>
        contractResponse(
          "search_index_rebuild",
          {
            object: "search_index",
            collection_id: COLLECTION_ID,
            index: "01M481FV9XEG39KB7YDGFQ7VPJ_01M5AP23VCFN28W4QZT9NSQBTC",
            status: "building",
            documents: 3,
            last_built_at: NOW,
            rebuild_requested_at: NOW,
          },
          { status: 202 }
        ),
      output: /status:\s+building/,
    },
    {
      argv: ["collections", "restore", "posts"],
      request: "POST /v1/collections/posts/restore",
      response: () => contractResponse("collections_restore", collection()),
      output: "Restored collection posts",
    },
    {
      argv: ["collections", "history", "posts"],
      request: "GET /v1/collections/posts/schema-changes?limit=100",
      response: () =>
        contractResponse("schema_changes_list", page([schemaChange])),
      output: /v2\s+add_field\s+ci\s+cli\s+\S+\s+Titles/,
    },
    {
      argv: ["fields", "delete", "posts", "title"],
      request: `DELETE /v1/fields/${title.id}`,
      routes: {
        "GET /v1/collections/posts/fields": () =>
          contractResponse("fields_list", page([title])),
      },
      response: () =>
        contractResponse("fields_delete", {
          ...title,
          deleted_at: NOW,
          purge_after: NOW,
        }),
      output: `Deleted field title. Restore it with: nohead fields restore posts ${title.id}`,
    },
    {
      argv: ["records", "publish", REC_A],
      request: `POST /v1/records/${REC_A}/publication`,
      response: () =>
        contractResponse(
          "records_publish",
          record(REC_A, {}, { published_at: NOW, revision: 2 })
        ),
      output: `Published ${REC_A} (revision 2)`,
    },
    {
      argv: ["records", "unpublish", REC_A],
      request: `DELETE /v1/records/${REC_A}/publication`,
      response: () =>
        contractResponse(
          "records_unpublish",
          record(REC_A, {}, { revision: 3 })
        ),
      output: `Unpublished ${REC_A} (revision 3)`,
    },
    {
      argv: ["records", "delete", REC_A],
      request: `DELETE /v1/records/${REC_A}`,
      response: () =>
        contractResponse(
          "records_delete",
          record(REC_A, {}, { deleted_at: NOW, purge_after: NOW })
        ),
      output: `Deleted ${REC_A}. Undo with: nohead records restore ${REC_A}`,
    },
    {
      argv: ["records", "restore", REC_A],
      request: `POST /v1/records/${REC_A}/restore`,
      response: () =>
        contractResponse("records_restore", record(REC_A, {}, { revision: 4 })),
      output: `Restored ${REC_A} (revision 4)`,
    },
    {
      argv: ["drafts", "get", DRF_A, "--expand", "author, tags"],
      request: `GET /v1/drafts/${DRF_A}?expand=author%2Ctags`,
      response: () =>
        contractResponse(
          "drafts_get",
          draft(
            { title: "Hello" },
            { schedule: { merge_at: NOW, last_error: null } }
          )
        ),
      output: new RegExp(
        `changes: +title\nmerges at: +${NOW}\ncreated by: +ci\nupdated at: +${NOW}\ntitle: +Hello\n$`
      ),
    },
    {
      argv: ["drafts", "discard", DRF_A, "--yes"],
      request: `DELETE /v1/drafts/${DRF_A}`,
      response: () =>
        contractResponse("drafts_discard", draft({ title: "Hello" })),
      output: `Discarded ${DRF_A}`,
    },
    {
      // Across the project; only published_at's existence filters there.
      argv: ["search", "soup", "--filter", "published_at exists"],
      request: `GET /v1/projects/${PROJECT_ID}/search?q=soup&limit=20&filter%5Bpublished_at%5D%5Bexists%5D=true`,
      routes: {
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse(
            "collections_list",
            page([
              collection(),
              collection({ id: PRODUCTS_ID, slug: "products" }),
            ])
          ),
      },
      response: () =>
        contractResponse(
          "projects_search",
          found([
            record(REC_A, { title: "Lentil soup" }, { published_at: NOW }),
            record(
              REC_B,
              { title: "Soup bowl" },
              {
                collection_id: PRODUCTS_ID,
                collection: "products",
                published_at: NOW,
              }
            ),
          ])
        ),
      output: new RegExp(
        `${REC_A} +posts +published +Lentil soup\n${REC_B} +products +published +Soup bowl\n+2 matches\n$`
      ),
    },
    {
      argv: [
        "search",
        "soup",
        "--collection",
        "posts",
        "--filter",
        "servings>2",
        "--sort",
        "-created_at",
        "--limit",
        "5",
      ],
      request:
        "GET /v1/collections/posts/search?q=soup&filter%5Bservings%5D%5Bgt%5D=2&sort=-created_at&limit=5",
      routes: {
        "GET /v1/collections/posts": () =>
          contractResponse("collections_get", collection()),
      },
      response: () =>
        contractResponse(
          "collections_search",
          found([record(REC_A, { title: "Lentil soup" })])
        ),
      output: new RegExp(
        `${REC_A} +posts +unpublished +Lentil soup\n+1 match\n$`
      ),
    },
    {
      argv: ["flags"],
      request: "GET /v1/feature-flags",
      response: () =>
        contractResponse("feature_flags_list", {
          object: "feature_flags",
          organization_id: "org_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
          project_id: PROJECT_ID,
          flags: { self_serve_organizations: false },
        }),
      output: /self_serve_organizations\s+no/,
    },
    {
      argv: [
        "assets",
        "update",
        asset().id,
        "--filename",
        "menu.png",
        "--alt",
        "The spring menu",
      ],
      request: `PATCH /v1/assets/${asset().id}`,
      body: { filename: "menu.png", alt: "The spring menu" },
      response: () =>
        contractResponse("assets_update", {
          ...asset(),
          filename: "menu.png",
          alt: "The spring menu",
        }),
      output: "Updated menu.png",
    },
    {
      // An empty --alt clears it.
      argv: ["assets", "update", asset().id, "--alt", ""],
      request: `PATCH /v1/assets/${asset().id}`,
      body: { alt: null },
      response: () => contractResponse("assets_update", asset()),
      output: "Updated cover.png",
    },
    {
      argv: ["assets", "delete", asset().id],
      request: `DELETE /v1/assets/${asset().id}`,
      response: () =>
        contractResponse("assets_delete", {
          ...asset(),
          deleted_at: NOW,
          purge_after: NOW,
        }),
      output: `Deleted cover.png. Restore it with: nohead assets restore ${asset().id}`,
    },
    {
      argv: ["assets", "restore", asset().id],
      request: `POST /v1/assets/${asset().id}/restore`,
      response: () => contractResponse("assets_restore", asset()),
      output: "Restored cover.png",
    },
    {
      argv: ["webhooks", "list"],
      request: `GET /v1/projects/${PROJECT_ID}/webhooks?limit=100`,
      response: () => contractResponse("webhooks_list", page([webhook])),
      output: new RegExp(
        `${WEBHOOK_ID}\\s+https://example.com/hook\\s+record.published\\s+enabled`
      ),
    },
    {
      argv: ["webhooks", "list"],
      request: `GET /v1/projects/${PROJECT_ID}/webhooks?limit=100`,
      response: () =>
        contractResponse(
          "webhooks_list",
          page([{ ...webhook, published_only: true }])
        ),
      output: /record\.published \(published only\)\s+enabled/,
    },
    {
      argv: ["webhooks", "list"],
      request: `GET /v1/projects/${PROJECT_ID}/webhooks?limit=100`,
      response: () =>
        contractResponse(
          "webhooks_list",
          page([
            { ...webhook, last_status_code: 401, failing_since: NOW },
            {
              ...webhook,
              enabled: false,
              disabled_reason: "failing",
              failing_since: NOW,
            },
          ])
        ),
      output:
        /record\.published\s+failing\n.*record\.published\s+disabled \(failing\)/,
    },
    {
      argv: ["webhooks", "get", WEBHOOK_ID],
      request: `GET /v1/webhooks/${WEBHOOK_ID}`,
      response: () =>
        contractResponse("webhooks_get", {
          ...webhook,
          description: "Deploys",
          last_attempt_at: NOW,
          last_status_code: 401,
          failing_since: NOW,
        }),
      output: new RegExp(
        `description: +Deploys\nevents: +record.published\nstatus: +failing\nfailing since: +${NOW}\nlast attempt: +${NOW} \\(401\\)\nlast success: +never\n$`
      ),
    },
    {
      argv: ["webhooks", "get", WEBHOOK_ID],
      request: `GET /v1/webhooks/${WEBHOOK_ID}`,
      response: () =>
        contractResponse("webhooks_get", {
          ...webhook,
          enabled: false,
          disabled_reason: "failing",
          last_attempt_at: NOW,
          last_error: "timeout",
          last_succeeded_at: NOW,
          failing_since: NOW,
        }),
      output: new RegExp(
        `status: +disabled \\(failing\\)\n.*\nlast attempt: +${NOW} \\(timeout\\)\nlast success: +${NOW}\n$`
      ),
    },
    {
      // No attempt yet.
      argv: ["webhooks", "get", WEBHOOK_ID],
      request: `GET /v1/webhooks/${WEBHOOK_ID}`,
      response: () =>
        contractResponse("webhooks_get", {
          ...webhook,
          deleted_at: NOW,
          purge_after: NOW,
        }),
      output: /\nstatus: +deleted\n$/,
    },
    {
      argv: [
        "webhooks",
        "create",
        "--url",
        "https://example.com/hook",
        "--events",
        "record.created, record.published",
      ],
      request: `POST /v1/projects/${PROJECT_ID}/webhooks`,
      body: {
        url: "https://example.com/hook",
        description: null,
        event_types: ["record.created", "record.published"],
        published_only: false,
      },
      response: webhookCreated,
      output: "Signing secret: whsec_c2VjcmV0",
    },
    {
      argv: [
        "webhooks",
        "create",
        "--url",
        "https://example.com/hook",
        "--events",
        "record.*",
        "--published-only",
      ],
      request: `POST /v1/projects/${PROJECT_ID}/webhooks`,
      body: {
        url: "https://example.com/hook",
        description: null,
        event_types: ["record.*"],
        published_only: true,
      },
      response: webhookCreated,
      output: "Signing secret: whsec_c2VjcmV0",
    },
    {
      // Turns on again a webhook Nohead disabled.
      argv: ["webhooks", "update", WEBHOOK_ID, "--enable"],
      request: `PATCH /v1/webhooks/${WEBHOOK_ID}`,
      body: { enabled: true },
      response: () => contractResponse("webhooks_update", webhook),
      output: `Updated ${WEBHOOK_ID} (enabled)`,
    },
    {
      argv: [
        "webhooks",
        "update",
        WEBHOOK_ID,
        "--disable",
        "--url",
        "https://example.com/new",
        "--events",
        "record.*, asset.*",
        "--description",
        "",
        "--no-published-only",
      ],
      request: `PATCH /v1/webhooks/${WEBHOOK_ID}`,
      body: {
        enabled: false,
        url: "https://example.com/new",
        event_types: ["record.*", "asset.*"],
        description: null,
        published_only: false,
      },
      response: () =>
        contractResponse("webhooks_update", { ...webhook, enabled: false }),
      output: `Updated ${WEBHOOK_ID} (disabled)`,
    },
    {
      argv: ["webhooks", "update", WEBHOOK_ID, "--published-only"],
      request: `PATCH /v1/webhooks/${WEBHOOK_ID}`,
      body: { published_only: true },
      response: () =>
        contractResponse("webhooks_update", {
          ...webhook,
          published_only: true,
        }),
      output: `Updated ${WEBHOOK_ID} (enabled)`,
    },
    {
      argv: ["webhooks", "delete", WEBHOOK_ID],
      request: `DELETE /v1/webhooks/${WEBHOOK_ID}`,
      response: () =>
        contractResponse("webhooks_delete", {
          ...webhook,
          deleted_at: NOW,
          purge_after: NOW,
        }),
      output: `Deleted ${WEBHOOK_ID}`,
    },
    {
      argv: ["webhooks", "rotate-secret", WEBHOOK_ID],
      request: `POST /v1/webhooks/${WEBHOOK_ID}/secrets`,
      response: () =>
        contractResponse(
          "webhooks_rotate_secret",
          {
            id: "whs_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
            object: "webhook_secret",
            webhook_id: WEBHOOK_ID,
            expires_at: null,
            secret: "whsec_bmV3",
            created_at: NOW,
          },
          { status: 201 }
        ),
      output: "Signing secret: whsec_bmV3",
    },
    {
      argv: ["webhooks", "test", WEBHOOK_ID],
      request: `POST /v1/webhooks/${WEBHOOK_ID}/test`,
      response: () =>
        contractResponse(
          "webhooks_test",
          { ...delivery, status: "pending", attempts_count: 0 },
          { status: 202 }
        ),
      output: `Queued ${DELIVERY_ID}; follow it with: nohead webhooks delivery ${DELIVERY_ID}`,
    },
    {
      argv: ["webhooks", "deliveries", WEBHOOK_ID, "--status", "failed"],
      request: `GET /v1/webhooks/${WEBHOOK_ID}/deliveries?limit=100&filter%5Bstatus%5D=failed`,
      response: () =>
        contractResponse("webhook_deliveries_list", page([delivery])),
      output: new RegExp(
        `${DELIVERY_ID}\\s+record.published\\s+failed\\s+1\\s+500`
      ),
    },
    {
      argv: ["webhooks", "delivery", DELIVERY_ID],
      request: `GET /v1/webhook-deliveries/${DELIVERY_ID}`,
      response: () =>
        contractResponse("webhook_deliveries_get", {
          ...delivery,
          payload: {
            id: delivery.event.id,
            object: "event",
            type: "record.published",
            created_at: NOW,
            project_id: PROJECT_ID,
            actor: { type: "system", id: null, name: "System" },
            via: "scheduler",
            data: {
              record: record(REC_A, { title: "Hello" }, { published_at: NOW }),
              revision: 2,
              revision_id: "rev_01J9ZQ3F8X5W2K7M4N6P0R1S22",
            },
          },
          attempts: [
            {
              number: 1,
              status_code: 500,
              error: null,
              duration_ms: 120,
              response_body: "oops",
              created_at: NOW,
            },
          ],
        }),
      output: `record.published ${delivery.event.id}: failed\n  #1 500 (120 ms) ${NOW}`,
    },
    {
      argv: ["webhooks", "retry", DELIVERY_ID],
      request: `POST /v1/webhook-deliveries/${DELIVERY_ID}/retry`,
      response: () =>
        contractResponse(
          "webhook_deliveries_retry",
          { ...delivery, status: "pending" },
          { status: 202 }
        ),
      output: `Retrying ${DELIVERY_ID}`,
    },
  ])(
    "$argv",
    async ({ argv, request, body: sent, response, routes, output }) => {
      const api = () =>
        testRuntime({
          routes: {
            "GET /v1/me": me,
            ...routes,
            [request.split("?")[0]]: response,
          },
        })
      const lastRequest = async (t: ReturnType<typeof api>) => {
        const last = t.requests.at(-1)!
        const url = new URL(last.url)
        const text = await last.text()
        return {
          request: `${last.method} ${url.pathname}${url.search}`,
          body: text ? JSON.parse(text) : undefined,
        }
      }

      const t = api()
      await t.ok(argv)
      expect(await lastRequest(t)).toEqual({ request, body: sent })
      expect(t.out()).toMatch(output)

      const scripted = api()
      await scripted.ok(["--json", ...argv])
      const last = scripted.requests.at(-1)!
      expect(await lastRequest(scripted)).toEqual({ request, body: sent })
      expect(scripted.json()).toEqual(await (await response(last)).json())
      expect(scripted.err()).toBe("")
    }
  )
})

describe("paged lists", () => {
  it.each<{ argv: string[]; path: string; operation: string; item: unknown }>([
    {
      argv: ["collections", "list"],
      path: `/v1/projects/${PROJECT_ID}/collections`,
      operation: "collections_list",
      item: collection(),
    },
    {
      argv: ["collections", "history", "posts"],
      path: "/v1/collections/posts/schema-changes",
      operation: "schema_changes_list",
      item: schemaChange,
    },
    {
      argv: ["fields", "list", "posts"],
      path: "/v1/collections/posts/fields",
      operation: "fields_list",
      item: field({ key: "title" }),
    },
    {
      argv: ["webhooks", "list"],
      path: `/v1/projects/${PROJECT_ID}/webhooks`,
      operation: "webhooks_list",
      item: webhook,
    },
    {
      argv: ["webhooks", "deliveries", WEBHOOK_ID],
      path: `/v1/webhooks/${WEBHOOK_ID}/deliveries`,
      operation: "webhook_deliveries_list",
      item: delivery,
    },
    {
      argv: ["audit"],
      path: `/v1/projects/${PROJECT_ID}/audit-events`,
      operation: "audit_events_list",
      item: auditEvent,
    },
    {
      argv: ["records", "list", "posts"],
      path: "/v1/collections/posts/records",
      operation: "records_list",
      item: record(REC_A, { title: "Hello" }),
    },
    {
      argv: ["assets", "list"],
      path: `/v1/projects/${PROJECT_ID}/assets`,
      operation: "assets_list",
      item: asset(),
    },
    {
      argv: ["records", "history", REC_A],
      path: `/v1/records/${REC_A}/revisions`,
      operation: "record_revisions_list",
      item: revision(1),
    },
    {
      argv: ["records", "scheduled", "posts"],
      path: "/v1/collections/posts/scheduled-changes",
      operation: "scheduled_changes_list",
      item: {
        object: "scheduled_change",
        action: "publish",
        at: "2026-09-28T09:00:00.000Z",
        record_id: REC_A,
        draft_id: null,
      },
    },
    {
      argv: ["drafts", "list", "posts"],
      path: "/v1/collections/posts/drafts",
      operation: "drafts_list",
      item: draft({ title: "Hello again" }),
    },
    {
      argv: ["migrations", "list", "products"],
      path: "/v1/collections/products/migrations",
      operation: "migrations_list",
      item: migration("running"),
    },
  ])(
    "$argv.0 $argv.1 ends at a page with the next cursor, or follows every page with --all",
    async ({ argv, path, operation, item }) => {
      const api = () =>
        testRuntime({
          routes: {
            "GET /v1/me": me,
            "GET /v1/collections/posts": () =>
              contractResponse("collections_get", collection()),
            [`GET ${path}`]: (request) =>
              contractResponse(
                operation,
                new URL(request.url).searchParams.get("cursor")
                  ? page([item])
                  : page([item], "next-page")
              ),
          },
        })
      const lists = (t: ReturnType<typeof api>) =>
        t.requests
          .map((r) => new URL(r.url))
          .filter((url) => url.pathname === path)
          .map((url) => url.searchParams)

      const one = api()
      await one.ok([...argv, "--limit", "1"])
      expect(one.out()).toContain("More: --cursor next-page")
      expect(lists(one).map((q) => q.get("limit"))).toEqual(["1"])

      const json = api()
      await json.ok(["--json", ...argv])
      expect(json.json()).toEqual({
        data: [item],
        meta: { next_cursor: "next-page", has_more: true },
      })

      const next = api()
      await next.ok([...argv, "--cursor", "next-page"])
      expect(next.out()).not.toContain("More:")
      expect(lists(next)[0].get("cursor")).toBe("next-page")

      const all = api()
      await all.ok(["--json", ...argv, "--all"])
      expect(all.json().data).toHaveLength(2)
      expect(lists(all).map((q) => q.get("cursor"))).toEqual([
        null,
        "next-page",
      ])
      // Every page is read anyway, so as few requests as can be.
      expect(lists(all).map((q) => q.get("limit"))).toEqual(["100", "100"])
    }
  )

  // The contract allows it; the SDKs stop there, and so does the hint.
  it("offers no next page when has_more comes without a cursor", async () => {
    const t = testRuntime({
      routes: {
        "GET /v1/me": me,
        [`GET /v1/projects/${PROJECT_ID}/collections`]: () =>
          contractResponse("collections_list", {
            data: [collection()],
            meta: { next_cursor: null, has_more: true },
          }),
      },
    })

    await t.ok(["collections", "list"])
    expect(t.out()).toContain("posts")
    expect(t.out()).not.toContain("More:")
  })
})

// The whole message per case: a usage error from commander (an unknown
// option, say) would pass a test that checks only the exit code. Where the
// message is commander's, a pattern checks the parts that are ours.
describe("usage errors, refused before calling the API", () => {
  const ASSET = asset().id
  // Commander names the option or argument and quotes the value, in its own
  // order; the rule is ours.
  const positive = (...named: string[]) =>
    new RegExp(
      `${named.join(".*")}.*It must be a whole number of 1 or more\\.$`
    )
  // `help`: commander's own refusal, printed with the command's help.
  const cases: { argv: string[]; message: string | RegExp; help?: true }[] = [
    {
      argv: ["schema", "types", "nohead.schema.yaml", "--remote"],
      message: "Pass a schema file or --remote, not both",
    },
    {
      argv: ["collections", "delete", "posts"],
      message: "Refusing to delete posts without --yes",
    },
    {
      argv: ["fields", "add", "posts", "size", "--type", "float"],
      message: /--type.*'float'.*It must be one of: text, /,
      help: true,
    },
    {
      argv: ["fields", "migrate", "posts", "size", "--type", "float"],
      message: /--type.*'float'.*It must be one of: text, /,
      help: true,
    },
    {
      argv: [
        "fields",
        "add",
        "posts",
        "Author",
        "--type",
        "relation",
        "--returned",
        "name",
      ],
      message: "Field author has no target collection: pass --target",
    },
    {
      argv: [
        "fields",
        "add",
        "posts",
        "Title",
        "--type",
        "text",
        "--searchable",
        "name",
      ],
      message:
        '--searchable takes a list only for relation fields (got "name")',
    },
    {
      argv: [
        "fields",
        "add",
        "posts",
        "Title",
        "--type",
        "text",
        "--returned",
        "image_url",
      ],
      message:
        '--returned takes a list only for asset and relation fields (got "image_url")',
    },
    {
      argv: [
        "fields",
        "add",
        "posts",
        "Author",
        "--type",
        "relation",
        "--target",
        "authors",
        "--searchable",
      ],
      message:
        "A relation holds IDs, no words: pass --searchable with the related collection's field keys searches match",
    },
    {
      argv: [
        "fields",
        "add",
        "posts",
        "Author",
        "--type",
        "relation",
        "--searchable",
        "",
      ],
      message:
        "A relation holds IDs, no words: pass --searchable with the related collection's field keys searches match",
    },
    {
      argv: ["fields", "update", "posts", "size", "--max", "ten"],
      message: /--max.*'ten'.*It must be a number\.$/,
      help: true,
    },
    {
      argv: [
        "fields",
        "migrate",
        "products",
        "price",
        "--multiple",
        "--single",
      ],
      message: /'--single'.*'--multiple'/,
      help: true,
    },
    {
      argv: [
        "fields",
        "migrate",
        "products",
        "price",
        "--required",
        "--optional",
      ],
      message: /'--optional'.*'--required'/,
      help: true,
    },
    {
      argv: [
        "fields",
        "migrate",
        "products",
        "price",
        "--backfill",
        "",
        "--backfill-json",
        "0",
      ],
      message: /'--backfill-json <json>'.*'--backfill <text>'/,
      help: true,
    },
    {
      argv: [
        "fields",
        "update",
        "products",
        "price",
        "--optional",
        "--required",
      ],
      message: /'--optional'.*'--required'/,
      help: true,
    },
    {
      argv: ["records", "create", "posts"],
      message:
        "Provide record data with --set key=value, --data '{...}' or --data-file <path>",
    },
    {
      argv: ["records", "create", "posts", "--set", "views:=three"],
      message: '--set views:= expects JSON, got "three"',
    },
    {
      argv: ["records", "create", "posts", "--set", "novalue"],
      message: '--set expects key=value or key:=json, got "novalue"',
    },
    {
      argv: ["records", "create", "posts", "--data", "[1]"],
      message: "--data must be a JSON object",
    },
    {
      argv: ["records", "create", "posts", "--data-file", "missing.json"],
      message: /^Cannot read missing\.json: ENOENT/,
    },
    {
      argv: ["records", "list", "posts", "--status", "draft"],
      message: /--status.*'draft'.*published, unpublished\.$/,
      help: true,
    },
    {
      argv: ["records", "scheduled", "posts", "--sort", "soon"],
      message: /--sort.*'soon'.*at, -at\.$/,
      help: true,
    },
    {
      argv: ["records", "schedule", REC_A],
      message: "Pass --publish-at, --unpublish-at, or both",
    },
    {
      argv: ["records", "schedule", REC_A, "--publish-at", "tomorrow 9am"],
      message:
        "--publish-at must be an ISO 8601 time with a time zone (2026-10-01T09:00:00Z), an offset (+2h, +3d), or none",
    },
    {
      // No time zone.
      argv: ["records", "schedule", REC_A, "--publish-at", "2026-10-01T09:00"],
      message:
        "--publish-at must be an ISO 8601 time with a time zone (2026-10-01T09:00:00Z), an offset (+2h, +3d), or none",
    },
    {
      argv: ["records", "diff", REC_A, "--from", "one", "--to", "2"],
      message: positive("--from", "'one'"),
      help: true,
    },
    {
      argv: ["records", "revision", REC_A, "0"],
      message: positive("'0'", "'revision'"),
      help: true,
    },
    {
      argv: ["records", "revert", REC_A, "1.5"],
      message: positive("'1\\.5'", "'revision'"),
      help: true,
    },
    {
      argv: ["records", "publish", REC_A, "--if-revision", ""],
      message: positive("--if-revision", "''"),
      help: true,
    },
    {
      argv: ["records", "bulk", "publish", "posts"],
      message:
        "Give record IDs, or select records with --status, --filter, --deleted or --every",
    },
    {
      argv: ["records", "bulk", "archive", "posts", REC_A],
      message:
        /'archive'.*'action'.*publish, unpublish, delete, restore, update\.$/,
      help: true,
    },
    {
      argv: [
        "records",
        "bulk",
        "publish",
        "posts",
        REC_A,
        "--status",
        "unpublished",
      ],
      message: "Give record IDs or a selection, not both",
    },
    {
      argv: ["drafts", "list"],
      message: "Give a collection, or a record with --record",
    },
    {
      argv: ["drafts", "list", "posts", "--record", REC_A],
      message: "Give a collection or --record, not both",
    },
    {
      argv: ["drafts", "discard", DRF_A],
      message: `Refusing to discard ${DRF_A} without --yes`,
    },
    {
      argv: ["drafts", "schedule", DRF_A, "--merge-at", "none"],
      message: `--merge-at needs a time; cancel with: nohead drafts unschedule ${DRF_A}`,
    },
    {
      argv: ["assets", "update", ASSET],
      message: "Nothing to update: pass --filename or --alt",
    },
    {
      argv: ["webhooks", "update", "wh_1"],
      message:
        "Nothing to update: pass --enable, --disable, --url, --events, --description or --[no-]published-only",
    },
    {
      argv: ["webhooks", "update", "wh_1", "--events", " , "],
      message: "--events needs an event type, or * for all",
    },
    {
      argv: ["webhooks", "update", "wh_1", "--enable", "--disable"],
      message: /'--enable'.*'--disable'/,
      help: true,
    },
    {
      argv: ["assets", "upload", "cover.png", "back.png", "--alt", "A harbour"],
      message:
        "--alt describes one file: upload the files one at a time to give each its own",
    },
    {
      argv: ["assets", "list", "--kind", "image,photo"],
      message:
        /--kind.*'image,photo'.*"photo" isn't a kind: use image, video, audio, document, other\.$/,
      help: true,
    },
    {
      argv: ["assets", "url", ASSET, "--fit", "crop"],
      message: /--fit.*'crop'.*contain, cover, fill\.$/,
      help: true,
    },
    {
      argv: ["assets", "url", ASSET, "--quality", "101"],
      message: /--quality.*'101'.*It must be a whole number from 1 to 100\.$/,
      help: true,
    },
    {
      argv: ["audit", "--limit", "ten"],
      message: positive("--limit", "'ten'"),
      help: true,
    },
    {
      argv: ["audit", "--limit", "1e2"],
      message: positive("--limit", "'1e2'"),
      help: true,
    },
    {
      argv: ["search", "shoes", "--limit", "ten"],
      message: positive("--limit", "'ten'"),
      help: true,
    },
    {
      argv: ["search", "shoes", "--filter", "price<5"],
      message:
        'Across a project only --filter "published_at exists" (or !exists) works; pass --collection for more',
    },
    {
      argv: ["link", "key_123"],
      message: "key_123 is not a project ID (prj_...)",
    },
  ]
  const named = (argv: string[]) =>
    argv.map((arg) => (arg === "" ? '""' : arg)).join(" ")
  it.each(cases.map((c) => [named(c.argv), c] as const))(
    "nohead %s",
    async (_, { argv, message, help }) => {
      const t = testRuntime()

      expect(await run(["--json", ...argv], t.runtime)).toBe(ExitCode.Usage)
      expect(JSON.parse(t.err())).toEqual({
        error: {
          type: "invalid_request",
          message:
            typeof message === "string"
              ? message
              : expect.stringMatching(message),
        },
      })
      expect(t.requests).toHaveLength(0)

      // Without --json, the same message on stderr.
      const human = testRuntime()
      expect(await run(argv, human.runtime)).toBe(ExitCode.Usage)
      const said = JSON.parse(t.err()).error.message
      if (help) {
        const first = `error: ${said}\n`
        expect(human.err().slice(0, first.length)).toBe(first)
        expect(human.err()).toContain("\nUsage: nohead ")
      } else expect(human.err()).toBe(`Error: ${said}\n`)
    }
  )
})
