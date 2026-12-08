import { describe, expect, it } from "vitest";
import { checkTargetPolicy } from "./target-policy.js";

describe("checkTargetPolicy", () => {
  it("accepts HTTPS URLs", () => {
    const result = checkTargetPolicy({ url: "https://svc-abc.a.run.app/mcp" });

    expect(result.type).toBe("success");
    if (result.type === "success") {
      expect(result.url.hostname).toBe("svc-abc.a.run.app");
    }
  });

  it.each([
    "http://localhost:3000",
    "http://127.0.0.1:8080/mcp",
    "http://127.1",
    "http://[::1]:3000",
  ])("accepts plain HTTP for loopback URL %s", (url) => {
    expect(checkTargetPolicy({ url }).type).toBe("success");
  });

  it.each([
    "http://example.com",
    "http://svc-abc.a.run.app",
    "http://localhost.example.com",
    "http://10.0.0.1",
  ])("rejects plain HTTP for non-loopback URL %s", (url) => {
    expect(checkTargetPolicy({ url })).toEqual({
      type: "error",
      error: {
        kind: "insecure-scheme",
        message: expect.stringContaining("HTTPS is required"),
      },
    });
  });

  it.each(["ftp://example.com", "not a url", "https://[invalid-url"])(
    "rejects %s as an invalid URL",
    (url) => {
      expect(checkTargetPolicy({ url })).toMatchObject({
        type: "error",
        error: { kind: "invalid-url" },
      });
    },
  );
});
