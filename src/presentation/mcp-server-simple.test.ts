import { beforeEach, describe, expect, it, vi } from "vitest";
import type { McpProxy } from "../usecase/mcp-proxy/types.js";

const serverConstructor = vi.fn();
const connect = vi.fn(async () => {});

vi.mock("@modelcontextprotocol/sdk/server/index.js", () => ({
  Server: vi.fn(function (this: unknown, ...args: unknown[]) {
    serverConstructor(...args);
    return { connect };
  }),
}));

vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: vi.fn(function (this: unknown) {
    return {};
  }),
}));

vi.mock("./mcp-server-handlers.js", () => ({
  registerProxyHandlers: vi.fn(),
  setupGracefulShutdown: vi.fn(),
}));

const { setupSimpleMcpServer } = await import("./mcp-server-simple.js");

const proxy: McpProxy = {
  handleRequest: async () => ({ jsonrpc: "2.0", id: 1, result: {} }),
  handleMessage: async (message) => message,
};

describe("setupSimpleMcpServer", () => {
  beforeEach(() => {
    serverConstructor.mockClear();
  });

  it("advertises only server capabilities", async () => {
    await setupSimpleMcpServer({ name: "proxy", version: "0.0.0", proxy });

    const options = serverConstructor.mock.calls[0]?.[1] as {
      capabilities: Record<string, unknown>;
    };
    expect(Object.keys(options.capabilities).sort()).toEqual([
      "prompts",
      "resources",
      "tools",
    ]);
  });
});
