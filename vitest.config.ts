import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // Random order: a test that passes only after another is a defect.
    sequence: { shuffle: true },
    // A test that asserts nothing passes whatever the code does.
    expect: { requireAssertions: true },
    // Every test takes milliseconds: one that waits out a real backoff or
    // timer fails instead of slowing the suite.
    testTimeout: 1000,
  },
})
