import packageInfo from "../../package.json" with { type: "json" };
import { createAuthClient } from "../libs/auth/google-auth.js";
import { createHttpClient } from "../libs/http/http-client.js";
import { logger } from "../libs/logging/logger.js";
import { setupSimpleMcpServer } from "../presentation/mcp-server-simple.js";
import { createMcpProxy } from "./mcp-proxy/handler.js";
import { createSessionManager } from "./mcp-proxy/session-manager.js";
import {
  checkAudienceBinding,
  checkImpersonatorForwarding,
  checkTargetPolicy,
} from "./mcp-proxy/target-policy.js";
import type { ProxyOptions } from "./mcp-proxy/types.js";

type StartProxyResult =
  | { type: "success" }
  | { type: "error"; error: { kind: string; message: string } };

export async function startProxy(
  options: ProxyOptions,
): Promise<StartProxyResult> {
  logger.info(
    { url: options.url, timeout: options.timeout },
    "Starting proxy initialization",
  );

  // URLの検証
  if (!options.url) {
    logger.warn("URL validation failed: URL is required");
    return {
      type: "error",
      error: { kind: "validation-error", message: "URL is required" },
    };
  }

  const targetPolicy = checkTargetPolicy({
    url: options.url,
    ...(options.useAccessToken && { useAccessToken: true }),
    ...(options.accessTokenAllowedHosts && {
      accessTokenAllowedHosts: options.accessTokenAllowedHosts,
    }),
  });
  if (targetPolicy.type === "error") {
    logger.warn(
      { url: options.url, error: targetPolicy.error },
      "URL validation failed",
    );
    return {
      type: "error",
      error: {
        kind: "validation-error",
        message: targetPolicy.error.message,
      },
    };
  }

  const audienceBinding = checkAudienceBinding({
    url: targetPolicy.url,
    ...(options.audiences && { audiences: options.audiences }),
    ...(options.useAccessToken && { useAccessToken: true }),
    ...(options.allowAudienceMismatch && { allowAudienceMismatch: true }),
  });
  if (audienceBinding.type === "error") {
    logger.warn(
      { url: options.url, error: audienceBinding.error },
      "Audience validation failed",
    );
    return {
      type: "error",
      error: {
        kind: "validation-error",
        message: audienceBinding.error.message,
      },
    };
  }

  const impersonatorForwarding = checkImpersonatorForwarding({
    url: targetPolicy.url,
    ...(options.forwardImpersonatorToken && { forwardImpersonatorToken: true }),
    ...(options.impersonateServiceAccount && {
      impersonateServiceAccount: options.impersonateServiceAccount,
    }),
    ...(options.impersonatorTokenAllowedHosts && {
      impersonatorTokenAllowedHosts: options.impersonatorTokenAllowedHosts,
    }),
  });
  if (impersonatorForwarding.type === "error") {
    logger.warn(
      { url: options.url, error: impersonatorForwarding.error },
      "Impersonator token forwarding validation failed",
    );
    return {
      type: "error",
      error: {
        kind: "validation-error",
        message: impersonatorForwarding.error.message,
      },
    };
  }

  if (impersonatorForwarding.enabled) {
    process.stderr.write(impersonatorForwarding.warning);
  }

  try {
    logger.debug("Initializing auth client");
    const authClient = createAuthClient({
      ...(options.impersonateServiceAccount && {
        serviceAccountEmail: options.impersonateServiceAccount,
      }),
      ...(options.includeEmail !== undefined && {
        includeEmail: options.includeEmail,
      }),
      ...(options.useAccessToken && { useAccessToken: true }),
      emitImpersonatorToken: impersonatorForwarding.enabled,
    });

    // HTTPクライアントの初期化
    logger.debug("Initializing HTTP client");
    const httpClient = createHttpClient();

    // セッションマネージャーの初期化
    logger.debug("Initializing session manager");
    const sessionManager = createSessionManager();

    const proxyConfig = {
      targetUrl: options.url,
      timeout: options.timeout,
      authClient,
      httpClient,
      sessionManager,
      ...(options.audiences && { audiences: options.audiences }),
      ...(options.useAccessToken && { useAccessToken: true }),
      ...(options.extraHeaders && { extraHeaders: options.extraHeaders }),
    };

    // プロキシハンドラーの作成
    logger.debug("Creating MCP proxy handler");
    const proxy = createMcpProxy(proxyConfig);

    // MCPサーバーのセットアップと接続
    logger.info("Setting up MCP server");
    await setupSimpleMcpServer({
      name: "mcp-gcloud-adc-proxy",
      version: packageInfo.version,
      proxy,
    });

    // グレースフルシャットダウンの設定
    setupGracefulShutdown();

    logger.info("Proxy started successfully, waiting for requests");

    // プロセスが終了するまで待機
    await new Promise((resolve) => {
      process.on("SIGINT", resolve);
      process.on("SIGTERM", resolve);
    });

    return { type: "success" };
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : "Unknown error" },
      "Failed to start proxy",
    );
    return {
      type: "error",
      error: {
        kind: "initialization-error",
        message:
          error instanceof Error ? error.message : "Failed to start proxy",
      },
    };
  }
}

function setupGracefulShutdown(): void {
  const shutdown = () => {
    logger.info("Graceful shutdown initiated");
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  process.on("uncaughtException", (error) => {
    logger.error({ error: error.message }, "Uncaught exception");
    process.exit(1);
  });

  process.on("unhandledRejection", (reason) => {
    logger.error({ reason }, "Unhandled promise rejection");
    process.exit(1);
  });
}
