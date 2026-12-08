import { describe, expect, it } from "vitest";
import { startProxy } from "./start-proxy.js";

describe("startProxy", () => {
  it("rejects plain HTTP to non-loopback hosts before starting", async () => {
    const result = await startProxy({
      url: "http://example.com/mcp",
      timeout: 1000,
    });

    expect(result).toEqual({
      type: "error",
      error: {
        kind: "validation-error",
        message: expect.stringContaining("HTTPS is required"),
      },
    });
  });
});
