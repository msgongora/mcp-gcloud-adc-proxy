import type {
  JSONRPCMessage,
  JSONRPCRequest,
  JSONRPCResponse,
} from "@modelcontextprotocol/sdk/types.js";
import { logger } from "../../libs/logging/logger.js";
import {
  createAuthErrorResponse,
  createErrorResponseFromHttpError,
  createInternalErrorResponse,
  createInvalidResponseErrorResponse,
  isJSONRPCNotification,
  isJSONRPCRequest,
  validateJSONRPCResponse,
} from "../../presentation/mcp-proxy-handlers.js";
import type { McpProxy, ProxyConfig } from "./types.js";

const protectedHeaderNames = new Set([
  "accept",
  "authorization",
  "content-type",
  "mcp-session-id",
  "x-impersonator-id-token",
]);

const buildRequestHeaders = (config: ProxyConfig): Record<string, string> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };

  for (const [name, value] of Object.entries(config.extraHeaders ?? {})) {
    if (!protectedHeaderNames.has(name.toLowerCase())) {
      headers[name] = value;
    }
  }

  return headers;
};

const buildAuthHeader = async (
  config: ProxyConfig,
): Promise<
  | { type: "success"; value: string }
  | { type: "error"; error: { message: string } }
> => {
  if (config.useAccessToken) {
    if (!config.authClient.getAccessToken) {
      return {
        type: "error",
        error: {
          message:
            "Auth client does not support access tokens (getAccessToken not implemented)",
        },
      };
    }
    const result = await config.authClient.getAccessToken();
    if (result.type === "error") return result;
    return { type: "success", value: `Bearer ${result.token}` };
  }

  const audience = config.audiences || config.targetUrl;
  const result = await config.authClient.getIdToken(audience);
  if (result.type === "error") return result;
  return { type: "success", value: `Bearer ${result.token}` };
};

const attachImpersonatorHeader = async (
  config: ProxyConfig,
  headers: Record<string, string>,
): Promise<void> => {
  if (!config.authClient.getImpersonatorIdToken) {
    return;
  }

  const result = await config.authClient.getImpersonatorIdToken();
  if (result.type === "success") {
    headers["X-Impersonator-Id-Token"] = result.token;
    return;
  }

  logger.warn(
    { error: result.error },
    "Impersonator ID token unavailable; continuing without it",
  );
};

const handleRequest = async (
  config: ProxyConfig,
  request: JSONRPCRequest,
): Promise<JSONRPCResponse> => {
  logger.debug(
    { method: request.method, id: request.id },
    "Handling JSONRPC request",
  );

  try {
    const headers = buildRequestHeaders(config);

    const sessionId = config.sessionManager.getSessionId();
    if (sessionId) {
      headers["Mcp-Session-Id"] = sessionId;
      logger.debug({ sessionId }, "Added session ID to request headers");
    }

    const authResult = await buildAuthHeader(config);

    if (authResult.type === "error") {
      logger.warn(
        { method: request.method, id: request.id, error: authResult.error },
        "Authentication failed for request",
      );
      return createAuthErrorResponse(
        request.id,
        authResult.error.message,
        authResult.error,
      );
    }

    headers.Authorization = authResult.value;
    await attachImpersonatorHeader(config, headers);

    const httpResponse = await config.httpClient.post({
      url: config.targetUrl,
      headers,
      body: request,
      timeout: config.timeout,
    });

    if (httpResponse.type === "error") {
      if (
        httpResponse.error.kind === "http-error" &&
        httpResponse.error.status === 404
      ) {
        logger.debug("HTTP 404 received, clearing session");
        config.sessionManager.clearSession();
      }

      logger.warn(
        { method: request.method, id: request.id, error: httpResponse.error },
        "HTTP request failed",
      );
      return createErrorResponseFromHttpError(request.id, httpResponse.error);
    }

    if (request.method === "initialize") {
      const responseSessionId =
        httpResponse.headers["mcp-session-id"] ||
        httpResponse.headers["Mcp-Session-Id"];
      logger.debug(
        { headers: httpResponse.headers, responseSessionId },
        "Received initialize response",
      );
      if (responseSessionId) {
        config.sessionManager.setSessionId(responseSessionId);
      }
    }

    const responseData = httpResponse.data;

    const validatedResponse = validateJSONRPCResponse(responseData);
    if (!validatedResponse) {
      logger.warn(
        { method: request.method, id: request.id },
        "Invalid JSONRPC response received",
      );
      return createInvalidResponseErrorResponse(request.id, responseData);
    }

    logger.debug(
      { method: request.method, id: request.id },
      "Successfully handled JSONRPC request",
    );
    return validatedResponse;
  } catch (error) {
    logger.error(
      {
        method: request.method,
        id: request.id,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      "Unexpected error handling request",
    );
    return createInternalErrorResponse(request.id, error);
  }
};

const handleMessage = async (
  config: ProxyConfig,
  message: JSONRPCMessage,
): Promise<JSONRPCMessage> => {
  if (isJSONRPCRequest(message)) {
    return await handleRequest(config, message);
  }

  if (isJSONRPCNotification(message)) {
    const method = "method" in message ? message.method : "unknown";
    logger.debug({ method }, "Handling JSONRPC notification");

    try {
      const headers = buildRequestHeaders(config);

      const sessionId = config.sessionManager.getSessionId();
      if (sessionId) {
        headers["Mcp-Session-Id"] = sessionId;
        logger.debug({ sessionId }, "Added session ID to notification headers");
      }

      const authResult = await buildAuthHeader(config);

      if (authResult.type === "error") {
        logger.warn(
          { method, error: authResult.error },
          "Authentication failed for notification",
        );
        return message;
      }

      headers.Authorization = authResult.value;
      await attachImpersonatorHeader(config, headers);

      const httpResponse = await config.httpClient.post({
        url: config.targetUrl,
        headers,
        body: message,
        timeout: config.timeout,
      });

      if (
        httpResponse.type === "error" &&
        httpResponse.error.kind === "http-error" &&
        httpResponse.error.status === 404
      ) {
        logger.debug("HTTP 404 received in notification, clearing session");
        config.sessionManager.clearSession();
      }

      logger.debug({ method }, "Successfully handled JSONRPC notification");
      return message;
    } catch (error) {
      logger.warn(
        {
          method,
          error: error instanceof Error ? error.message : "Unknown error",
        },
        "Error handling notification",
      );
      return message;
    }
  }

  logger.debug("Received unknown message type, passing through");
  return message;
};

export function createMcpProxy(config: ProxyConfig): McpProxy {
  logger.debug(
    { targetUrl: config.targetUrl, timeout: config.timeout },
    "Creating MCP proxy",
  );

  return {
    handleRequest: (request: JSONRPCRequest) => handleRequest(config, request),
    handleMessage: (message: JSONRPCMessage) => handleMessage(config, message),
  };
}
