import { isLoopbackHost, matchesHostSuffix } from "../../libs/http/url.js";

type TargetPolicyError =
  | { kind: "invalid-url"; message: string }
  | { kind: "insecure-scheme"; message: string }
  | { kind: "host-not-allowed"; message: string };

type TargetPolicyResult =
  | { type: "success"; url: URL }
  | { type: "error"; error: TargetPolicyError };

type TargetPolicyInput = {
  url: string;
  useAccessToken?: boolean;
  accessTokenAllowedHosts?: readonly string[];
};

const googleApisDomain = "googleapis.com";

const parseUrl = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

const isAccessTokenHostAllowed = (
  hostname: string,
  allowedHosts: readonly string[],
): boolean =>
  matchesHostSuffix(hostname, googleApisDomain) ||
  allowedHosts.some((host) => host.toLowerCase() === hostname);

export const checkTargetPolicy = (
  input: TargetPolicyInput,
): TargetPolicyResult => {
  const url = parseUrl(input.url);
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    return {
      type: "error",
      error: {
        kind: "invalid-url",
        message: `URL must be HTTP or HTTPS: ${input.url}`,
      },
    };
  }

  if (url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
    return {
      type: "error",
      error: {
        kind: "insecure-scheme",
        message: `HTTPS is required for ${url.hostname}; plain HTTP is allowed only for localhost, 127.0.0.0/8 and [::1].`,
      },
    };
  }

  if (
    input.useAccessToken &&
    !isAccessTokenHostAllowed(url.hostname, input.accessTokenAllowedHosts ?? [])
  ) {
    return {
      type: "error",
      error: {
        kind: "host-not-allowed",
        message: `Access-token mode only sends OAuth tokens to ${googleApisDomain} and its subdomains; ${url.hostname} is not allowed. Pass --unsafe-access-token-host ${url.hostname} to override.`,
      },
    };
  }

  return { type: "success", url };
};
