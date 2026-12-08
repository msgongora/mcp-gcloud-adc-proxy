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

  describe("access-token mode", () => {
    it.each([
      "https://developerknowledge.googleapis.com/mcp",
      "https://googleapis.com/mcp",
    ])("accepts Google API host %s", (url) => {
      expect(checkTargetPolicy({ url, useAccessToken: true }).type).toBe(
        "success",
      );
    });

    it.each([
      "https://evil.com/mcp",
      "https://googleapis.com.evil.com/mcp",
      "https://evilgoogleapis.com/mcp",
      "https://googleapis.com@evil.com/mcp",
      "https://svc-abc.a.run.app/mcp",
    ])("rejects non-Google host %s", (url) => {
      expect(checkTargetPolicy({ url, useAccessToken: true })).toEqual({
        type: "error",
        error: {
          kind: "host-not-allowed",
          message: expect.stringContaining("--unsafe-access-token-host"),
        },
      });
    });

    it("accepts a host listed in accessTokenAllowedHosts", () => {
      const result = checkTargetPolicy({
        url: "https://mcp.internal.example/mcp",
        useAccessToken: true,
        accessTokenAllowedHosts: ["MCP.Internal.Example"],
      });

      expect(result.type).toBe("success");
    });

    it("matches allowed hosts exactly", () => {
      const result = checkTargetPolicy({
        url: "https://sub.mcp.internal.example/mcp",
        useAccessToken: true,
        accessTokenAllowedHosts: ["mcp.internal.example"],
      });

      expect(result).toMatchObject({
        type: "error",
        error: { kind: "host-not-allowed" },
      });
    });

    it("still requires HTTPS for allowed non-loopback hosts", () => {
      const result = checkTargetPolicy({
        url: "http://evil.com/mcp",
        useAccessToken: true,
        accessTokenAllowedHosts: ["evil.com"],
      });

      expect(result).toMatchObject({
        type: "error",
        error: { kind: "insecure-scheme" },
      });
    });

    it("requires loopback hosts to be allowed explicitly", () => {
      expect(
        checkTargetPolicy({
          url: "http://localhost:3000",
          useAccessToken: true,
        }),
      ).toMatchObject({ type: "error", error: { kind: "host-not-allowed" } });

      expect(
        checkTargetPolicy({
          url: "http://localhost:3000",
          useAccessToken: true,
          accessTokenAllowedHosts: ["localhost"],
        }).type,
      ).toBe("success");
    });

    it("does not restrict hosts in ID-token mode", () => {
      expect(checkTargetPolicy({ url: "https://evil.com/mcp" }).type).toBe(
        "success",
      );
    });
  });
});
