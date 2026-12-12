import { describe, expect, it } from "vitest"

import type { CommandContext } from "./context.ts"
import { count, printNotice, styled } from "./output.ts"
import { testRuntime } from "./test/runtime.ts"

describe("count", () => {
  it("names one thing in the singular, and none or several in the plural", () => {
    expect([0, 1, 2].map((n) => count(n, "record"))).toEqual([
      "0 records",
      "1 record",
      "2 records",
    ])
    expect(count(2, "entry", "entries")).toBe("2 entries")
  })
})

describe("printNotice", () => {
  // A record value, say, with an escape sequence that sets the title.
  const notice = ["Saved ", styled("bold", "a\u001b]0;pwned\u0007b")]

  it.each([
    [false, "Saved a]0;pwnedb\n"],
    [true, "Saved \u001b[1ma]0;pwnedb\u001b[22m\n"],
  ])(
    "styles text only where stderr shows colors (%s), and never passes on escapes from content",
    (colors, written) => {
      const t = testRuntime({})
      t.runtime.colors = { stdout: false, stderr: colors }

      printNotice({ runtime: t.runtime, options: {} } as CommandContext, notice)

      expect(t.err()).toBe(written)
    }
  )
})
