import type {
  Collection,
  Field,
  NoheadDraft,
  NoheadRecord as RecordModel,
  RecordRevision,
} from "@nohead/sdk"

export const NOW = "2026-09-27T12:00:00.000Z"
export const PROJECT_ID = "prj_01J9ZQ3F8X5W2K7M4N6P0R1S2T"
export const COLLECTION_ID = "col_01J9ZQ3F8X5W2K7M4N6P0R1S2T"

/**
 * A field of any type, configured by the test: `configuration` is any
 * options, as the contract checks responses (the SDK's types can lag it).
 */
export function field(
  overrides: Partial<Omit<Field, "configuration">> &
    Pick<Field, "key"> & { configuration?: Record<string, unknown> }
): Field {
  return {
    id: `fld_${Buffer.from(overrides.key).toString("hex")}`,
    object: "field",
    collection_id: COLLECTION_ID,
    name: overrides.key,
    type: "text",
    required: false,
    multiple: false,
    position: 0,
    configuration: {},
    deleted_at: null,
    purge_after: null,
    aliases: [],
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  } as Field
}

export function collection(overrides: Partial<Collection> = {}): Collection {
  return {
    id: COLLECTION_ID,
    object: "collection",
    project_id: PROJECT_ID,
    name: "Posts",
    slug: "posts",
    description: null,
    schema_version: 2,
    deleted_at: null,
    purge_after: null,
    public_search: false,
    fields: [field({ key: "title", required: true })],
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  }
}

export function record(
  id: string,
  data: RecordModel["data"],
  overrides: Partial<RecordModel> = {}
): RecordModel {
  return {
    id,
    object: "record",
    collection_id: COLLECTION_ID,
    collection: "posts",
    published_at: null,
    revision: 1,
    schema_version: 2,
    deleted_at: null,
    purge_after: null,
    history_pruned_through: null,
    data,
    editor_url: `https://app.nohead.io/projects/${PROJECT_ID}/collections/${COLLECTION_ID}/records/${id}`,
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  }
}

export const DRF_A = "drf_01J9ZQ3F8X5W2K7M4N6P0R1S2A"

export function draft(
  data: NoheadDraft["data"],
  overrides: Partial<NoheadDraft> = {}
): NoheadDraft {
  return {
    id: DRF_A,
    object: "draft",
    record_id: "rec_01J9ZQ3F8X5W2K7M4N6P0R1S2A",
    collection_id: COLLECTION_ID,
    collection: "posts",
    base_revision: 2,
    revision: 1,
    data,
    changed_fields: Object.keys(data),
    schedule: { merge_at: null, last_error: null },
    editor_url: `https://app.nohead.io/projects/prj_01J9ZQ3F8X5W2K7M4N6P0R1S2T/collections/${COLLECTION_ID}/records/rec_01J9ZQ3F8X5W2K7M4N6P0R1S2A`,
    created_by: {
      type: "api_key",
      id: "key_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
      name: "ci",
    },
    edited_by: [],
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  }
}

export function revision(
  number: number,
  overrides: Partial<RecordRevision> = {}
): RecordRevision {
  return {
    id: `rev_01J9ZQ3F8X5W2K7M4N6P0R1S2${number}`,
    object: "record_revision",
    record_id: "rec_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    revision: number,
    operation: number === 1 ? "create" : "update",
    actor: {
      type: "api_key",
      id: "key_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
      name: "ci",
    },
    via: "cli",
    note: null,
    schema_version: 2,
    reverted_to_revision: null,
    changed_fields: ["title"],
    redacted_fields: [],
    draft: null,
    created_at: NOW,
    ...overrides,
  }
}

export function asset(status: "pending" | "ready" = "ready") {
  return {
    id: "ast_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    object: "asset" as const,
    project_id: PROJECT_ID,
    filename: "cover.png",
    alt: null,
    content_type: "image/png",
    byte_size: 3,
    width: status === "ready" ? 40 : null,
    height: status === "ready" ? 30 : null,
    duration_ms: null,
    has_audio: null,
    status,
    deleted_at: null,
    purge_after: null,
    image_url: null,
    poster_url: null,
    preview_url: null,
    file_url: status === "ready" ? "https://storage.test/original" : null,
    media_url: null,
    uploaded_at: status === "ready" ? NOW : null,
    created_at: NOW,
    updated_at: NOW,
  }
}

/** A field's definition in a migration: what the test gives, over plain text. */
type Definition = Partial<
  Pick<Field, "type" | "multiple" | "required"> & {
    configuration: Record<string, unknown>
  }
>

/**
 * What a migration and its preview share: by default products.price, from text
 * to decimal. `to` is what changes from `from`; `records` are the counts that
 * aren't zero.
 */
function migrationOf({
  from = {},
  to = { type: "decimal" },
  records = { total: 2, converted: 1 },
}: {
  from?: Definition
  to?: Definition
  records?: Record<string, number>
}) {
  const before = {
    type: "text",
    configuration: {},
    multiple: false,
    required: false,
    ...from,
  }
  return {
    field_id: field({ key: "price" }).id,
    from: before,
    to: { ...before, ...to },
    records: {
      total: 0,
      unchanged: 0,
      converted: 0,
      backfilled: 0,
      cleared: 0,
      invalid: 0,
      ...records,
    },
  }
}

type MigrationOptions = Parameters<typeof migrationOf>[0] &
  Record<string, unknown>

/** What a migration's dry run answers. */
export function migrationPreview({
  from,
  to,
  records,
  ...overrides
}: MigrationOptions = {}) {
  return {
    object: "field_migration_preview",
    ...migrationOf({ from, to, records }),
    conversion: "conditional",
    samples: [],
    ...overrides,
  }
}

export function migration(
  status: "pending" | "running" | "complete" | "failed",
  { from, to, records, ...overrides }: MigrationOptions = {}
) {
  return {
    id: "mig_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    object: "field_migration",
    collection_id: COLLECTION_ID,
    ...migrationOf({ from, to, records }),
    status,
    backfill: null,
    on_invalid: "fail",
    time_zone: null,
    failure: null,
    schema_change_id:
      status === "complete" ? "sch_01J9ZQ3F8X5W2K7M4N6P0R1S2T" : null,
    cancel_requested_at: null,
    actor: {
      type: "api_key",
      id: "key_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
      name: "ci",
    },
    via: "cli",
    note: null,
    request_id: "req_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    created_at: NOW,
    started_at: status === "pending" ? null : NOW,
    completed_at: ["complete", "failed"].includes(status) ? NOW : null,
    ...overrides,
  }
}

export const ME = {
  object: "principal" as const,
  type: "api_key" as const,
  user: null,
  api_key: {
    id: "key_01J9ZQ3F8X5W2K7M4N6P0R1S2T",
    name: "ci",
    scopes: ["records:read" as const],
    published_only: false,
    project_id: PROJECT_ID,
    expires_at: null,
    collections: null,
  },
}

export const REC_A = "rec_01J9ZQ3F8X5W2K7M4N6P0R1S2A"
export const REC_B = "rec_01J9ZQ3F8X5W2K7M4N6P0R1S2B"
