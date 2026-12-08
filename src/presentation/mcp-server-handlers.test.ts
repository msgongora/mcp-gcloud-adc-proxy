import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import type {
  JSONRPCMessage,
  JSONRPCResponse,
} from "@modelcontextprotocol/sdk/types.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import type { McpProxy } from "../usecase/mcp-proxy/types.js";
import { registerProxyHandlers } from "./mcp-server-handlers.js";

type RequestHandler = (
  request: { method: string; params?: unknown },
  extra: unknown,
) => Promise<unknown>;

const buildServerStub = () => {
  let initializeHandler: RequestHandler | undefined;
  const server = {
    setRequestHandler: (_schema: unknown, handler: RequestHandler) => {
      initializeHandler = handler;
    },
    fallbackRequestHandler: undefined as RequestHandler | undefined,
  };
  return {
    server: server as unknown as Server,
    getInitializeHandler: () => initializeHandler,
    getFallbackHandler: () => server.fallbackRequestHandler,
  };
};

const buildProxyStub = (response: JSONRPCResponse): McpProxy => ({
  handleRequest: async () => response,
  handleMessage: async (message: JSONRPCMessage) => message,
});

const successResponse = {
  jsonrpc: "2.0",
  id: "proxy-1",
  result: { content: [{ type: "text", text: "research result" }] },
} as JSONRPCResponse;

const errorResponse = {
  jsonrpc: "2.0",
  id: "proxy-1",
  error: {
    code: -32603,
    message: "Invalid response format from target server",
  },
} as unknown as JSONRPCResponse;

describe("registerProxyHandlers", () => {
  describe("fallbackRequestHandler", () => {
    it("returns the result from a successful response", async () => {
      const { server, getFallbackHandler } = buildServerStub();
      registerProxyHandlers(server, {
        proxy: buildProxyStub(successResponse),
        idGenerator: () => "proxy-1",
      });

      const handler = getFallbackHandler();
      const result = await handler?.({ method: "tools/call" }, {});

      expect(result).toEqual({
        content: [{ type: "text", text: "research result" }],
      });
    });

    it("propagates an error response as McpError", async () => {
      const { server, getFallbackHandler } = buildServerStub();
      registerProxyHandlers(server, {
        proxy: buildProxyStub(errorResponse),
        idGenerator: () => "proxy-1",
      });

      const handler = getFallbackHandler();
      const result = handler?.({ method: "tools/call" }, {});

      await expect(result).rejects.toThrow(McpError);
      await expect(result).rejects.toThrow(
        /Invalid response format from target server/,
      );
    });

    it("returns an empty result when the response has neither result nor error", async () => {
      const { server, getFallbackHandler } = buildServerStub();
      registerProxyHandlers(server, {
        proxy: buildProxyStub({
          jsonrpc: "2.0",
          id: "proxy-1",
        } as unknown as JSONRPCResponse),
        idGenerator: () => "proxy-1",
      });

      const handler = getFallbackHandler();
      const result = await handler?.({ method: "tools/call" }, {});

      expect(result).toEqual({});
    });
  });

  describe("initialize handler", () => {
    it("returns the result from a successful response", async () => {
      const { server, getInitializeHandler } = buildServerStub();
      registerProxyHandlers(server, {
        proxy: buildProxyStub(successResponse),
        idGenerator: () => "proxy-1",
      });

      const handler = getInitializeHandler();
      const result = await handler?.({ method: "initialize", params: {} }, {});

      expect(result).toEqual({
        content: [{ type: "text", text: "research result" }],
      });
    });

    it("propagates an error response as McpError", async () => {
      const { server, getInitializeHandler } = buildServerStub();
      registerProxyHandlers(server, {
        proxy: buildProxyStub(errorResponse),
        idGenerator: () => "proxy-1",
      });

      const handler = getInitializeHandler();
      const result = handler?.({ method: "initialize", params: {} }, {});

      await expect(result).rejects.toThrow(McpError);
    });
  });
});
