import { afterEach, describe, expect, it, vi } from "vitest";
import { startProxy } from "./start-proxy.js";

describe("startProxy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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

  it("rejects access-token mode for non-Google hosts before starting", async () => {
    const result = await startProxy({
      url: "https://example.com/mcp",
      timeout: 1000,
      useAccessToken: true,
    });

    expect(result).toEqual({
      type: "error",
      error: {
        kind: "validation-error",
        message: expect.stringContaining("--unsafe-access-token-host"),
      },
    });
  });

  it("rejects impersonator token forwarding without impersonation", async () => {
    const result = await startProxy({
      url: "https://svc-abc.a.run.app/mcp",
      timeout: 1000,
      forwardImpersonatorToken: true,
    });

    expect(result).toEqual({
      type: "error",
      error: {
        kind: "validation-error",
        message:
          "--forward-impersonator-token requires --impersonate-service-account",
      },
    });
  });

  it("rejects impersonator token forwarding to non-Cloud Run hosts", async () => {
    const result = await startProxy({
      url: "https://custom.example.com/mcp",
      timeout: 1000,
      impersonateServiceAccount: "sa@project.iam.gserviceaccount.com",
      forwardImpersonatorToken: true,
    });

    expect(result).toEqual({
      type: "error",
      error: {
        kind: "validation-error",
        message: expect.stringContaining("--impersonator-token-host"),
      },
    });
  });

  it("rejects an ID token audience for a different host", async () => {
    const result = await startProxy({
      url: "https://attacker.example.com/mcp",
      timeout: 1000,
      audiences: "https://victim.a.run.app",
    });

    expect(result).toEqual({
      type: "error",
      error: {
        kind: "validation-error",
        message: expect.stringContaining("--allow-audience-mismatch"),
      },
    });
  });

  it("warns once on stderr when impersonator token forwarding is enabled", async () => {
    const stderrWrite = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    const proxyPromise = startProxy({
      url: "https://svc-abc.a.run.app/mcp",
      timeout: 1000,
      impersonateServiceAccount: "sa@project.iam.gserviceaccount.com",
      forwardImpersonatorToken: true,
    });
    setTimeout(() => process.emit("SIGINT", "SIGINT"), 100);

    const result = await proxyPromise;

    expect(result.type).toBe("success");
    const warnings = stderrWrite.mock.calls.filter(([chunk]) =>
      String(chunk).includes("X-Impersonator-Id-Token"),
    );
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]?.[0])).toContain("svc-abc.a.run.app");
  }, 10000);
});
