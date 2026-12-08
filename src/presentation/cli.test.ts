import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logger } from "../libs/logging/logger.js";
import * as startProxyModule from "../usecase/start-proxy.js";
import {
  type CliOptions,
  executeProxyCommand,
  parseHeaders,
  validateCliOptions,
} from "./cli.js";

// モック関数
const mockStartProxy = vi.fn();

describe("CLI", () => {
  let mockStderr: ReturnType<typeof vi.spyOn>;
  let mockExit: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    mockStderr = vi
      .spyOn(process.stderr, "write")
      // biome-ignore lint/suspicious/noExplicitAny: Mock型の制約により必要
      .mockImplementation(() => true) as any;
    mockExit = vi
      .spyOn(process, "exit")
      // biome-ignore lint/suspicious/noExplicitAny: Mock型の制約により必要
      .mockImplementation(() => undefined as never) as any;
    vi.spyOn(startProxyModule, "startProxy").mockImplementation(mockStartProxy);
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("バリデーション", () => {
    it("有効なオプションを受け入れる", () => {
      expect(() =>
        validateCliOptions({
          url: "https://example.com",
          timeout: 60000,
        }),
      ).not.toThrow();
    });

    it("HTTPとHTTPSの両方を受け入れる", () => {
      expect(() =>
        validateCliOptions({
          url: "http://example.com",
          timeout: 60000,
        }),
      ).not.toThrow();

      expect(() =>
        validateCliOptions({
          url: "https://example.com",
          timeout: 60000,
        }),
      ).not.toThrow();
    });

    it("無効なURL形式を拒否する", () => {
      expect(() =>
        validateCliOptions({
          url: "https://[invalid-url",
          timeout: 60000,
        }),
      ).toThrow("Invalid URL format");
    });

    it("負のタイムアウトを拒否する", () => {
      expect(() =>
        validateCliOptions({
          url: "https://example.com",
          timeout: -1,
        }),
      ).toThrow("Timeout must be positive");
    });

    it("accepts timeouts longer than ten minutes", () => {
      expect(() =>
        validateCliOptions({
          url: "https://example.com",
          timeout: 1_800_000,
        }),
      ).not.toThrow();
    });

    it("rejects access tokens with service-account impersonation", () => {
      expect(() =>
        validateCliOptions({
          url: "https://example.com",
          timeout: 60_000,
          useAccessToken: true,
          impersonateServiceAccount: "test-sa@project.iam.gserviceaccount.com",
        }),
      ).toThrow(
        "Access-token mode does not support service-account impersonation",
      );
    });
  });

  describe("executeProxyCommand", () => {
    it("有効なオプションでstartProxyを呼び出す", async () => {
      const options: CliOptions = {
        url: "https://example.com",
        timeout: 60000,
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      expect(mockStartProxy).toHaveBeenCalledWith(options);
    });

    it("ログ出力を適切に処理する", async () => {
      const options: CliOptions = {
        url: "https://example.com",
        timeout: 120000,
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      // プロキシが正しいオプションで呼び出されることを確認
      expect(mockStartProxy).toHaveBeenCalledWith({
        url: "https://example.com",
        timeout: 120000,
      });
    });

    it("startProxyのエラーを処理する", async () => {
      const options: CliOptions = {
        url: "https://example.com",
        timeout: 120000,
      };
      mockStartProxy.mockResolvedValue({
        type: "error",
        error: { kind: "connection-error", message: "Connection failed" },
      });

      await executeProxyCommand(options);

      expect(mockStderr).toHaveBeenCalledWith(
        "Failed to start proxy: Connection failed\n",
      );
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it("予期しないエラーを処理する", async () => {
      const options: CliOptions = {
        url: "https://example.com",
        timeout: 120000,
      };
      mockStartProxy.mockResolvedValue({
        type: "error",
        error: { kind: "unknown-error", message: "Unknown error" },
      });

      await executeProxyCommand(options);

      expect(mockStderr).toHaveBeenCalledWith(
        "Failed to start proxy: Unknown error\n",
      );
      expect(mockExit).toHaveBeenCalledWith(1);
    });

    it("無効なプロトコルでバリデーションエラーを投げる", async () => {
      const options: CliOptions = {
        url: "ftp://example.com", // HTTPでもHTTPSでもない
        timeout: 120000,
      };

      await expect(executeProxyCommand(options)).rejects.toThrow(
        "URL must be HTTP or HTTPS",
      );
    });

    it("passes useAccessToken to startProxy", async () => {
      const options: CliOptions = {
        url: "https://example.com",
        timeout: 60000,
        useAccessToken: true,
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      expect(mockStartProxy).toHaveBeenCalledWith(
        expect.objectContaining({ useAccessToken: true }),
      );
    });

    it("passes accessTokenAllowedHosts to startProxy", async () => {
      const options: CliOptions = {
        url: "https://mcp.internal.example",
        timeout: 60000,
        useAccessToken: true,
        accessTokenAllowedHosts: ["mcp.internal.example"],
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      expect(mockStartProxy).toHaveBeenCalledWith(
        expect.objectContaining({
          accessTokenAllowedHosts: ["mcp.internal.example"],
        }),
      );
    });

    it("passes forwardImpersonatorToken to startProxy", async () => {
      const options: CliOptions = {
        url: "https://example.com",
        timeout: 60000,
        impersonateServiceAccount: "test-sa@project.iam.gserviceaccount.com",
        forwardImpersonatorToken: true,
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      expect(mockStartProxy).toHaveBeenCalledWith(
        expect.objectContaining({ forwardImpersonatorToken: true }),
      );
    });

    it("passes impersonatorTokenAllowedHosts to startProxy", async () => {
      const options: CliOptions = {
        url: "https://mcp.example.com",
        timeout: 60000,
        impersonateServiceAccount: "test-sa@project.iam.gserviceaccount.com",
        forwardImpersonatorToken: true,
        impersonatorTokenAllowedHosts: ["mcp.example.com"],
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      expect(mockStartProxy).toHaveBeenCalledWith(
        expect.objectContaining({
          impersonatorTokenAllowedHosts: ["mcp.example.com"],
        }),
      );
    });

    it("passes allowAudienceMismatch to startProxy", async () => {
      const options: CliOptions = {
        url: "https://mcp.example.com",
        timeout: 60000,
        audiences: "https://svc-abc.a.run.app",
        allowAudienceMismatch: true,
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      expect(mockStartProxy).toHaveBeenCalledWith(
        expect.objectContaining({ allowAudienceMismatch: true }),
      );
    });

    it("passes extraHeaders to startProxy", async () => {
      const options: CliOptions = {
        url: "https://example.com",
        timeout: 60000,
        extraHeaders: { "X-goog-user-project": "my-project" },
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      expect(mockStartProxy).toHaveBeenCalledWith(
        expect.objectContaining({
          extraHeaders: { "X-goog-user-project": "my-project" },
        }),
      );
    });

    it("logs header names without logging header values", async () => {
      const loggerInfo = vi.spyOn(logger, "info");
      const options: CliOptions = {
        url: "https://example.com",
        timeout: 60000,
        extraHeaders: { "X-Api-Key": "secret-value" },
      };
      mockStartProxy.mockResolvedValue({ type: "success" });

      await executeProxyCommand(options);

      const logFields = loggerInfo.mock.calls[0]?.[0];
      expect(logFields).toMatchObject({ extraHeaderNames: ["X-Api-Key"] });
      expect(logFields).not.toHaveProperty("extraHeaders");
    });
  });

  describe("parseHeaders", () => {
    it("parses a single Key=Value header", () => {
      expect(parseHeaders(["X-Custom=value"])).toEqual({ "X-Custom": "value" });
    });

    it("parses multiple headers", () => {
      expect(parseHeaders(["X-A=1", "X-B=2"])).toEqual({
        "X-A": "1",
        "X-B": "2",
      });
    });

    it("handles values containing = correctly", () => {
      expect(parseHeaders(["X-Token=abc=def=="])).toEqual({
        "X-Token": "abc=def==",
      });
    });

    it("returns empty object for undefined input", () => {
      expect(parseHeaders(undefined)).toEqual({});
    });

    it("throws on missing = separator", () => {
      expect(() => parseHeaders(["NoEqualsSign"])).toThrow(
        'Invalid header format: "NoEqualsSign"',
      );
    });
  });

  describe("validateCliOptions with extraHeaders", () => {
    it("rejects headers with empty key", () => {
      expect(() =>
        validateCliOptions({
          url: "https://example.com",
          timeout: 60000,
          extraHeaders: { "": "value" },
        }),
      ).toThrow("Header key cannot be empty");
    });
  });
});
