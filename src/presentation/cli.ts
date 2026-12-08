#!/usr/bin/env node
import { cli, define } from "gunshi";
import packageInfo from "../../package.json" with { type: "json" };
import { logger } from "../libs/logging/logger.js";
import { startProxy } from "../usecase/start-proxy.js";

export function parseHeaders(
  raw: string[] | undefined,
): Record<string, string> {
  if (!raw) return {};
  return Object.fromEntries(
    raw.map((h) => {
      const idx = h.indexOf("=");
      if (idx === -1) {
        throw new Error(`Invalid header format: "${h}". Expected Key=Value`);
      }
      return [h.slice(0, idx), h.slice(idx + 1)];
    }),
  );
}

const proxyCommand = define({
  name: "mcp-gcloud-adc-proxy",
  description: "Google Cloud Run MCP Server Proxy with ADC authentication",
  args: {
    url: {
      type: "string",
      short: "u",
      required: true,
      description:
        "MCP server URL (HTTPS; plain HTTP only for localhost, 127.0.0.0/8 or [::1])",
    },
    timeout: {
      type: "number",
      short: "t",
      default: 120000,
      description: "HTTP request timeout in milliseconds",
    },
    "impersonate-service-account": {
      type: "string",
      description: "Service account email for impersonation (optional)",
    },
    audiences: {
      type: "string",
      description:
        "ID token audience (optional, defaults to target URL). Must have the same host as --url unless --allow-audience-mismatch is given",
    },
    "allow-audience-mismatch": {
      type: "boolean",
      description:
        "Allow an --audiences value whose host differs from --url, or that is not a URL (custom domain or load balancer in front of Cloud Run, IAP OAuth client ID). The --url host receives a token valid for that audience",
    },
    "include-email": {
      type: "boolean",
      description: "Include email in ID token (default: true)",
    },
    "forward-impersonator-token": {
      type: "boolean",
      description:
        "When impersonating, forward the original ADC user's ID token in X-Impersonator-Id-Token (default: false). Requires --impersonate-service-account and an HTTPS *.run.app URL unless the host is listed with --impersonator-token-host",
    },
    "impersonator-token-host": {
      type: "string",
      multiple: true,
      description:
        "Also allow --forward-impersonator-token to send the user's ID token to this exact host (repeatable; HTTPS required)",
    },
    "access-token": {
      type: "boolean",
      description:
        "Use OAuth2 access token instead of ID token (for Google APIs such as Google Knowledge MCP). Only sent to googleapis.com and its subdomains unless --unsafe-access-token-host is given",
    },
    "unsafe-access-token-host": {
      type: "string",
      multiple: true,
      description:
        "Also allow access-token mode to send the cloud-platform OAuth token to this exact host (repeatable; HTTPS still required unless loopback). The host receives a token that can act as you on Google Cloud",
    },
    header: {
      type: "string",
      multiple: true,
      description:
        "Extra HTTP header to forward (Key=Value format, repeatable)",
    },
  },
  examples: `# Basic usage (HTTPS)
$ mcp-gcloud-adc-proxy --url https://my-service-abc123-uc.a.run.app

# Local development (HTTP)
$ mcp-gcloud-adc-proxy --url http://localhost:3000

# With custom timeout
$ mcp-gcloud-adc-proxy -u https://my-service-abc123-uc.a.run.app -t 60000

# With service account impersonation
$ mcp-gcloud-adc-proxy -u https://my-service-abc123-uc.a.run.app --impersonate-service-account sa@project.iam.gserviceaccount.com

# With custom audience on the same host
$ mcp-gcloud-adc-proxy -u https://my-service-abc123-uc.a.run.app/mcp --audiences https://my-service-abc123-uc.a.run.app

# Custom domain in front of Cloud Run (audience on a different host)
$ mcp-gcloud-adc-proxy -u https://mcp.example.com/mcp --audiences https://my-service-abc123-uc.a.run.app --allow-audience-mismatch

# Google Knowledge MCP (OAuth2 access token mode)
$ mcp-gcloud-adc-proxy -u https://developerknowledge.googleapis.com/mcp --access-token --header X-goog-user-project=my-project

# Forward the original user identity while impersonating a service account
$ mcp-gcloud-adc-proxy -u https://my-service-abc123-uc.a.run.app --impersonate-service-account sa@project.iam.gserviceaccount.com --forward-impersonator-token`,
  run: async (ctx) => {
    const {
      url,
      timeout,
      "impersonate-service-account": impersonateServiceAccount,
      audiences,
      "allow-audience-mismatch": allowAudienceMismatch,
      "include-email": includeEmail,
      "forward-impersonator-token": forwardImpersonatorToken,
      "access-token": accessToken,
    } = ctx.values;
    const rawHeaders = ctx.values.header as string[] | undefined;
    const accessTokenAllowedHosts = ctx.values["unsafe-access-token-host"] as
      | string[]
      | undefined;
    const impersonatorTokenAllowedHosts = ctx.values[
      "impersonator-token-host"
    ] as string[] | undefined;
    await executeProxyCommand({
      url,
      timeout,
      ...(typeof impersonateServiceAccount === "string" && {
        impersonateServiceAccount,
      }),
      ...(typeof audiences === "string" && { audiences }),
      ...(allowAudienceMismatch === true && { allowAudienceMismatch: true }),
      ...(typeof includeEmail === "boolean" && { includeEmail }),
      ...(typeof forwardImpersonatorToken === "boolean" && {
        forwardImpersonatorToken,
      }),
      ...(impersonatorTokenAllowedHosts?.length && {
        impersonatorTokenAllowedHosts,
      }),
      ...(accessToken === true && { useAccessToken: true }),
      ...(accessTokenAllowedHosts?.length && { accessTokenAllowedHosts }),
      ...(rawHeaders?.length && { extraHeaders: parseHeaders(rawHeaders) }),
    });
  },
});

export type CliOptions = {
  url: string;
  timeout: number;
  impersonateServiceAccount?: string;
  audiences?: string;
  allowAudienceMismatch?: boolean;
  includeEmail?: boolean;
  useAccessToken?: boolean;
  accessTokenAllowedHosts?: string[];
  extraHeaders?: Record<string, string>;
  forwardImpersonatorToken?: boolean;
  impersonatorTokenAllowedHosts?: string[];
};

export function validateCliOptions(options: CliOptions): void {
  const { url, timeout } = options;

  if (!url.startsWith("https://") && !url.startsWith("http://")) {
    throw new Error("URL must be HTTP or HTTPS");
  }

  try {
    new URL(url);
  } catch {
    throw new Error("Invalid URL format");
  }

  if (timeout <= 0) {
    throw new Error("Timeout must be positive");
  }

  if (options.useAccessToken && options.impersonateServiceAccount) {
    throw new Error(
      "Access-token mode does not support service-account impersonation",
    );
  }

  if (options.extraHeaders) {
    for (const key of Object.keys(options.extraHeaders)) {
      if (!key.trim()) {
        throw new Error("Header key cannot be empty");
      }
    }
  }
}

export async function executeProxyCommand(options: CliOptions): Promise<void> {
  logger.info(
    {
      url: options.url,
      timeout: options.timeout,
      impersonateServiceAccount: options.impersonateServiceAccount,
      audiences: options.audiences,
      allowAudienceMismatch: options.allowAudienceMismatch,
      includeEmail: options.includeEmail,
      useAccessToken: options.useAccessToken,
      accessTokenAllowedHosts: options.accessTokenAllowedHosts,
      forwardImpersonatorToken: options.forwardImpersonatorToken,
      impersonatorTokenAllowedHosts: options.impersonatorTokenAllowedHosts,
      extraHeaderNames: options.extraHeaders
        ? Object.keys(options.extraHeaders)
        : undefined,
    },
    "Executing proxy command",
  );

  validateCliOptions(options);

  const result = await startProxy({
    url: options.url,
    timeout: options.timeout,
    ...(options.impersonateServiceAccount && {
      impersonateServiceAccount: options.impersonateServiceAccount,
    }),
    ...(options.audiences && { audiences: options.audiences }),
    ...(options.allowAudienceMismatch && { allowAudienceMismatch: true }),
    ...(options.includeEmail !== undefined && {
      includeEmail: options.includeEmail,
    }),
    ...(options.useAccessToken && { useAccessToken: true }),
    ...(options.accessTokenAllowedHosts && {
      accessTokenAllowedHosts: options.accessTokenAllowedHosts,
    }),
    ...(options.extraHeaders && { extraHeaders: options.extraHeaders }),
    ...(options.forwardImpersonatorToken !== undefined && {
      forwardImpersonatorToken: options.forwardImpersonatorToken,
    }),
    ...(options.impersonatorTokenAllowedHosts && {
      impersonatorTokenAllowedHosts: options.impersonatorTokenAllowedHosts,
    }),
  });

  if (result.type === "error") {
    logger.error({ error: result.error }, "Failed to start proxy from CLI");
    process.stderr.write(`Failed to start proxy: ${result.error.message}\n`);
    process.exit(1);
  }
}

export async function runCli(): Promise<void> {
  await cli(process.argv.slice(2), proxyCommand, {
    name: "mcp-gcloud-adc-proxy",
    version: packageInfo.version,
    description: "Google Cloud Run MCP Server Proxy with ADC authentication",
    renderHeader: async () => "",
  });
}

// CLI実行をindex.tsに移動（MCP Inspectorとの競合を防ぐため）
