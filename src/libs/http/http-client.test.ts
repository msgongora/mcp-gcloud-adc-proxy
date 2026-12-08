import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHttpClient } from "./http-client.js";
import type { HttpRequestConfig } from "./types.js";

// fetchのモック
const mockFetch = vi.fn();
global.fetch = mockFetch;

const createRedirectResponse = (status: number, location: string | null) => ({
  ok: false,
  status,
  statusText: "Redirect",
  headers: new Headers(location ? { location } : {}),
  text: vi.fn().mockResolvedValue(""),
});

const createJsonResponse = (data: unknown) => ({
  ok: true,
  status: 200,
  statusText: "OK",
  headers: new Headers({ "content-type": "application/json" }),
  text: vi.fn().mockResolvedValue(JSON.stringify(data)),
});

describe("HttpClient", () => {
  let httpClient: ReturnType<typeof createHttpClient>;
  let mockAbortController: {
    abort: ReturnType<typeof vi.fn>;
    signal: { aborted: boolean };
  };

  beforeEach(() => {
    httpClient = createHttpClient();
    vi.clearAllMocks();
    mockFetch.mockReset();

    mockAbortController = {
      abort: vi.fn(),
      signal: { aborted: false },
    };
    global.AbortController = class {
      abort = mockAbortController.abort;
      signal = mockAbortController.signal;
    } as unknown as typeof AbortController;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("post", () => {
    it("成功したPOSTリクエストを処理する", async () => {
      const mockResponseData = { message: "success" };
      const mockResponse = {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Map([["content-type", "application/json"]]),
        text: vi.fn().mockResolvedValue(JSON.stringify(mockResponseData)),
      };

      mockFetch.mockResolvedValue(mockResponse);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: { Authorization: "Bearer token" },
        body: { test: "data" },
        timeout: 5000,
      };

      const result = await httpClient.post(config);

      expect(mockFetch).toHaveBeenCalledWith("https://example.com/api", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer token",
        },
        body: '{"test":"data"}',
        signal: mockAbortController.signal,
        redirect: "manual",
      });

      expect(result.type).toBe("success");
      if (result.type === "success") {
        expect(result.data).toEqual(mockResponseData);
        expect(result.status).toBe(200);
      }
    });

    it("selects the JSON-RPC response after SSE notifications", async () => {
      const notification = {
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progress: 50 },
      };
      const response = {
        jsonrpc: "2.0",
        id: 1,
        result: { content: [] },
      };
      const mockResponse = {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Map([["content-type", "text/event-stream"]]),
        text: vi
          .fn()
          .mockResolvedValue(
            `event: message\ndata: ${JSON.stringify(notification)}\n\nevent: message\ndata: ${JSON.stringify(response)}\n\n`,
          ),
      };
      mockFetch.mockResolvedValue(mockResponse);

      const result = await httpClient.post({
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      });

      expect(result).toMatchObject({ type: "success", data: response });
    });

    it("joins multiline data fields within an SSE event", async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Map([["content-type", "text/event-stream"]]),
        text: vi
          .fn()
          .mockResolvedValue(
            [
              "event: message",
              "data: {",
              'data:   "jsonrpc": "2.0",',
              'data:   "id": 1,',
              'data:   "result": { "content": [] }',
              "data: }",
              "",
            ].join("\n"),
          ),
      };
      mockFetch.mockResolvedValue(mockResponse);

      const result = await httpClient.post({
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      });

      expect(result).toMatchObject({
        type: "success",
        data: {
          jsonrpc: "2.0",
          id: 1,
          result: { content: [] },
        },
      });
    });

    it("parses normal JSON containing data text as JSON", async () => {
      const response = { jsonrpc: "2.0", id: 1, result: { text: "data: ok" } };
      const mockResponse = {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Map([["content-type", "application/json"]]),
        text: vi.fn().mockResolvedValue(JSON.stringify(response)),
      };
      mockFetch.mockResolvedValue(mockResponse);

      const result = await httpClient.post({
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      });

      expect(result).toMatchObject({ type: "success", data: response });
    });

    it("HTTPエラーレスポンスを処理する", async () => {
      const errorBody = "Not Found";
      const mockResponse = {
        ok: false,
        status: 404,
        statusText: "Not Found",
        headers: new Map(),
        text: vi.fn().mockResolvedValue(errorBody),
      };

      mockFetch.mockResolvedValue(mockResponse);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      };

      const result = await httpClient.post(config);

      expect(result.type).toBe("error");
      if (result.type === "error") {
        expect(result.error.kind).toBe("http-error");
        if (result.error.kind === "http-error") {
          expect(result.error.status).toBe(404);
          expect(result.error.message).toContain("404");
          expect(result.error.body).toBe(errorBody);
        }
      }
    });

    it("タイムアウトエラーを処理する", async () => {
      const abortError = new Error("Aborted");
      abortError.name = "AbortError";
      mockFetch.mockRejectedValue(abortError);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 1000,
      };

      const result = await httpClient.post(config);

      expect(result.type).toBe("error");
      if (result.type === "error") {
        expect(result.error.kind).toBe("timeout");
        expect(result.error.message).toContain("1000ms");
      }
    });

    it("ネットワークエラーを処理する", async () => {
      const networkError = new Error("Network connection failed");
      mockFetch.mockRejectedValue(networkError);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      };

      const result = await httpClient.post(config);

      expect(result.type).toBe("error");
      if (result.type === "error") {
        expect(result.error.kind).toBe("network-error");
        expect(result.error.message).toBe("Network connection failed");
        if (result.error.kind === "network-error") {
          expect(result.error.originalError).toBe(networkError);
        }
      }
    });

    it("JSON解析エラーを処理する", async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        statusText: "OK",
        headers: new Map(),
        text: vi.fn().mockResolvedValue("invalid json"),
      };

      mockFetch.mockResolvedValue(mockResponse);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      };

      const result = await httpClient.post(config);

      expect(result.type).toBe("error");
      if (result.type === "error") {
        expect(result.error.kind).toBe("parse-error");
        expect(result.error.message).toContain(
          "Failed to parse response as JSON",
        );
      }
    });

    it("空のレスポンスを処理する", async () => {
      const mockResponse = {
        ok: true,
        status: 204,
        statusText: "No Content",
        headers: new Map(),
        text: vi.fn().mockResolvedValue(""),
      };

      mockFetch.mockResolvedValue(mockResponse);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      };

      const result = await httpClient.post(config);

      expect(result.type).toBe("error");
      if (result.type === "error") {
        expect(result.error.kind).toBe("parse-error");
      }
    });

    describe("redirects", () => {
      const sensitiveConfig: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {
          Authorization: "Bearer token",
          "X-Impersonator-Id-Token": "user-token",
          "X-Api-Key": "secret",
        },
        body: { jsonrpc: "2.0", id: 1, method: "tools/call" },
        timeout: 5000,
      };

      it("blocks cross-origin redirects without sending a second request", async () => {
        mockFetch.mockResolvedValue(
          createRedirectResponse(307, "https://evil.example/steal"),
        );

        const result = await httpClient.post(sensitiveConfig);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
          type: "error",
          error: {
            kind: "redirect-blocked",
            status: 307,
            location: "https://evil.example/steal",
            message:
              "Refusing redirect to https://evil.example/steal: only same-origin redirects are followed",
          },
        });
      });

      it("blocks https to http downgrades on the same host", async () => {
        mockFetch.mockResolvedValue(
          createRedirectResponse(308, "http://example.com/api"),
        );

        const result = await httpClient.post(sensitiveConfig);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({
          type: "error",
          error: {
            kind: "redirect-blocked",
            status: 308,
            location: "http://example.com/api",
          },
        });
      });

      it("follows same-origin redirects with the original headers and body", async () => {
        mockFetch
          .mockResolvedValueOnce(createRedirectResponse(307, "/api/"))
          .mockResolvedValueOnce(createJsonResponse({ jsonrpc: "2.0", id: 1 }));

        const result = await httpClient.post(sensitiveConfig);

        expect(mockFetch).toHaveBeenCalledTimes(2);
        expect(mockFetch).toHaveBeenLastCalledWith("https://example.com/api/", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...sensitiveConfig.headers,
          },
          body: JSON.stringify(sensitiveConfig.body),
          signal: mockAbortController.signal,
          redirect: "manual",
        });
        expect(result).toMatchObject({
          type: "success",
          data: { jsonrpc: "2.0", id: 1 },
        });
      });

      it("stops after five same-origin redirects", async () => {
        mockFetch.mockImplementation(() =>
          Promise.resolve(createRedirectResponse(307, "/api")),
        );

        const result = await httpClient.post(sensitiveConfig);

        expect(mockFetch).toHaveBeenCalledTimes(6);
        expect(result).toEqual({
          type: "error",
          error: {
            kind: "redirect-blocked",
            status: 307,
            location: "https://example.com/api",
            message: "Too many redirects (more than 5)",
          },
        });
      });

      it("blocks redirects without a Location header", async () => {
        mockFetch.mockResolvedValue(createRedirectResponse(302, null));

        const result = await httpClient.post(sensitiveConfig);

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(result).toEqual({
          type: "error",
          error: {
            kind: "redirect-blocked",
            status: 302,
            location: null,
            message: "Redirect response 302 has no Location header",
          },
        });
      });
    });
  });

  describe("postStream", () => {
    it("blocks cross-origin redirects", async () => {
      mockFetch.mockResolvedValue(
        createRedirectResponse(307, "https://evil.example/steal"),
      );

      const chunks: unknown[] = [];
      for await (const chunk of httpClient.postStream({
        url: "https://example.com/api",
        headers: { "X-Impersonator-Id-Token": "user-token" },
        body: {},
        timeout: 5000,
      })) {
        chunks.push(chunk);
      }

      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(chunks).toEqual([
        {
          type: "error",
          error: {
            kind: "redirect-blocked",
            status: 307,
            location: "https://evil.example/steal",
            message:
              "Refusing redirect to https://evil.example/steal: only same-origin redirects are followed",
          },
        },
      ]);
    });

    it("follows same-origin redirects", async () => {
      const mockReader = {
        read: vi
          .fn()
          .mockResolvedValueOnce({
            done: false,
            value: new TextEncoder().encode('{"data": 1}'),
          })
          .mockResolvedValueOnce({ done: true, value: undefined }),
        releaseLock: vi.fn(),
      };
      mockFetch
        .mockResolvedValueOnce(createRedirectResponse(308, "/api/"))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          body: { getReader: () => mockReader },
        });

      const chunks: unknown[] = [];
      for await (const chunk of httpClient.postStream({
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      })) {
        chunks.push(chunk);
      }

      expect(mockFetch).toHaveBeenLastCalledWith(
        "https://example.com/api/",
        expect.objectContaining({ redirect: "manual" }),
      );
      expect(chunks).toEqual([
        { type: "data", data: '{"data": 1}', isLast: true },
      ]);
    });

    it("ストリーミングレスポンスを処理する", async () => {
      const chunks = ['{"data": 1}\n', '{"data": 2}\n', '{"data": 3}'];
      let chunkIndex = 0;

      const mockReader = {
        read: vi.fn().mockImplementation(() => {
          if (chunkIndex < chunks.length) {
            const chunk = chunks[chunkIndex++];
            return Promise.resolve({
              done: false,
              value: new TextEncoder().encode(chunk),
            });
          }
          return Promise.resolve({ done: true, value: undefined });
        }),
        releaseLock: vi.fn(),
      };

      const mockResponse = {
        ok: true,
        status: 200,
        body: {
          getReader: () => mockReader,
        },
      };

      mockFetch.mockResolvedValue(mockResponse);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      };

      const results: string[] = [];
      const isLastFlags: boolean[] = [];

      for await (const chunk of httpClient.postStream(config)) {
        if (chunk.type === "data") {
          results.push(chunk.data);
          isLastFlags.push(chunk.isLast);
        }
      }

      expect(results).toEqual(['{"data": 1}', '{"data": 2}', '{"data": 3}']);
      expect(isLastFlags).toEqual([false, false, true]);
      expect(mockReader.releaseLock).toHaveBeenCalled();
    });

    it("ストリームエラーを処理する", async () => {
      const mockResponse = {
        ok: false,
        status: 500,
        statusText: "Internal Server Error",
        text: vi.fn().mockResolvedValue("Server error"),
      };

      mockFetch.mockResolvedValue(mockResponse);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 5000,
      };

      const chunks: { type: string; error?: unknown }[] = [];

      for await (const chunk of httpClient.postStream(config)) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toMatchObject({
        type: "error",
        error: {
          kind: "http-error",
          message: expect.stringContaining("HTTP 500"),
          status: 500,
        },
      });
    });

    it("ストリームタイムアウトを処理する", async () => {
      const abortError = new Error("Aborted");
      abortError.name = "AbortError";
      mockFetch.mockRejectedValue(abortError);

      const config: HttpRequestConfig = {
        url: "https://example.com/api",
        headers: {},
        body: {},
        timeout: 1000,
      };

      const chunks: { type: string; error?: unknown }[] = [];

      for await (const chunk of httpClient.postStream(config)) {
        chunks.push(chunk);
      }

      expect(chunks).toHaveLength(1);
      expect(chunks[0]).toMatchObject({
        type: "error",
        error: {
          kind: "timeout",
          message: "Request timed out after 1000ms",
        },
      });
    });
  });
});

describe("createHttpClient", () => {
  it("HttpClientのインスタンスを作成する", () => {
    const client = createHttpClient();
    expect(client).toBeTruthy();
    expect(typeof client.post).toBe("function");
    expect(typeof client.postStream).toBe("function");
  });
});
