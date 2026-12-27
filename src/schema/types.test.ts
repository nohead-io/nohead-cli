import ts from "typescript"
import { describe, expect, it } from "vitest"

import { fromYaml } from "./format.ts"
import { toTypeScript } from "./types.ts"

const types = (yaml: string) => toTypeScript(fromYaml(yaml, "schema.yaml"))
const withField = (field: string) =>
  types(`collections:\n  posts:\n    fields:\n      it: ${field}\n`)

describe("schema types", () => {
  it.each([
    ["{ type: text, required: true }", "it: string"],
    ["long_text", "it?: string"],
    ["integer", "it?: number"],
    ["decimal", "it?: number"],
    ["boolean", "it?: boolean"],
    ["date", "it?: string"],
    ["json", "it?: unknown"],
    ["asset", "it?: string"],
    ["{ type: relation, collection: authors }", "it?: string"],
    ["{ type: enum, options: [Sale, Rent] }", 'it?: "Sale" | "Rent"'],
    [
      "{ type: enum, options: [Sale, Rent], multiple: true }",
      'it?: ("Sale" | "Rent")[]',
    ],
    ["{ type: asset, multiple: true, required: true }", "it: string[]"],
  ])("types %s as %s", (field, line) => {
    expect(withField(field).split("\n")).toContain(`  ${line}`)
  })

  it.each([
    ["date", "(YYYY-MM-DD)"],
    ["{ type: date, include_time: true }", "(ISO 8601 time)"],
    ["asset", "(asset ID)"],
    ["{ type: relation, collection: authors }", "(record ID in authors)"],
  ])("says what the string of %s holds", (field, holds) => {
    expect(withField(field)).toContain(`/** It ${holds} */`)
  })

  it("lets a read choose the type of rich text, a string unless it says", () => {
    const rich = withField("{ type: rich_text, required: true }")
    expect(rich).toContain("export interface PostsData<RichText = string> {")
    expect(rich.split("\n")).toContain("  it: RichText")
    expect(withField("text")).not.toContain("RichText")
  })

  it("keeps any choice or help text inside its string or comment", () => {
    const choice = 'a"b\\c\u009b'
    const written = withField(
      JSON.stringify({
        type: "enum",
        options: [choice],
        description: "Ends */ here\n\u001b[2J and goes on",
      })
    )
    const { diagnostics } = ts.transpileModule(written, {
      reportDiagnostics: true,
    })
    expect(diagnostics).toEqual([])
    const literals: string[] = []
    const visit = (node: ts.Node) => {
      if (ts.isStringLiteral(node)) literals.push(node.text)
      ts.forEachChild(node, visit)
    }
    visit(ts.createSourceFile("t.ts", written, ts.ScriptTarget.Latest))
    expect(literals).toEqual([choice])
    // eslint-disable-next-line no-control-regex
    expect(written).not.toMatch(/[\u001b\u009b]/)
  })

  it.each([
    [
      "an enum without options",
      "collections:\n  posts:\n    fields:\n      kind: enum\n",
      "posts.kind: an enum needs options",
    ],
    [
      "two collections with one name",
      "collections:\n  blog-posts: {}\n  blog_posts: {}\n",
      "blog-posts and blog_posts would both be BlogPostsData",
    ],
  ])("refuses %s", (_, yaml, message) => {
    expect(() => types(yaml)).toThrow(message)
  })
})
