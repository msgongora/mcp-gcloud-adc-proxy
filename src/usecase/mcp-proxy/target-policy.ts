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

type ImpersonatorForwardingError =
  | { kind: "forwarding-requires-impersonation"; message: string }
  | { kind: "insecure-scheme"; message: string }
  | { kind: "host-not-allowed"; message: string };

type ImpersonatorForwardingResult =
  | { type: "success"; enabled: false }
  | { type: "success"; enabled: true; warning: string }
  | { type: "error"; error: ImpersonatorForwardingError };

type ImpersonatorForwardingInput = {
  url: URL;
  forwardImpersonatorToken?: boolean;
  impersonateServiceAccount?: string;
  impersonatorTokenAllowedHosts?: readonly string[];
};

type AudienceBindingResult =
  | { type: "success" }
  | { type: "error"; error: { kind: "audience-mismatch"; message: string } };

type AudienceBindingInput = {
  url: URL;
  audiences?: string;
  useAccessToken?: boolean;
  allowAudienceMismatch?: boolean;
};

const googleApisDomain = "googleapis.com";
const cloudRunDomain = "run.app";

const isListedHost = (
  hostname: string,
  allowedHosts: readonly string[],
): boolean => allowedHosts.some((host) => host.toLowerCase() === hostname);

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
  isListedHost(hostname, allowedHosts);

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

export const checkAudienceBinding = (
  input: AudienceBindingInput,
): AudienceBindingResult => {
  if (
    input.useAccessToken ||
    !input.audiences ||
    input.allowAudienceMismatch ||
    isLoopbackHost(input.url.hostname)
  ) {
    return { type: "success" };
  }

  const audienceHost = parseUrl(input.audiences)?.hostname;
  if (audienceHost === input.url.hostname) {
    return { type: "success" };
  }

  return {
    type: "error",
    error: {
      kind: "audience-mismatch",
      message: `--audiences ${input.audiences} does not match the --url host ${input.url.hostname}, so ${input.url.hostname} would receive an ID token that is valid for another service. Pass --allow-audience-mismatch if this is intended (custom domain, load balancer or IAP).`,
    },
  };
};

export const checkImpersonatorForwarding = (
  input: ImpersonatorForwardingInput,
): ImpersonatorForwardingResult => {
  if (!input.forwardImpersonatorToken) {
    return { type: "success", enabled: false };
  }

  if (!input.impersonateServiceAccount) {
    return {
      type: "error",
      error: {
        kind: "forwarding-requires-impersonation",
        message:
          "--forward-impersonator-token requires --impersonate-service-account",
      },
    };
  }

  const { hostname, protocol } = input.url;

  if (protocol !== "https:") {
    return {
      type: "error",
      error: {
        kind: "insecure-scheme",
        message: `--forward-impersonator-token requires an HTTPS --url; ${input.url.origin} is not HTTPS.`,
      },
    };
  }

  if (
    !matchesHostSuffix(hostname, cloudRunDomain) &&
    !isListedHost(hostname, input.impersonatorTokenAllowedHosts ?? [])
  ) {
    return {
      type: "error",
      error: {
        kind: "host-not-allowed",
        message: `--forward-impersonator-token only sends your ID token to *.${cloudRunDomain} hosts; ${hostname} is not allowed. Pass --impersonator-token-host ${hostname} to allow it.`,
      },
    };
  }

  return {
    type: "success",
    enabled: true,
    warning: `Warning: --forward-impersonator-token sends your Google ID token to ${hostname} in X-Impersonator-Id-Token. That server can replay it for up to an hour to any service that accepts it.\n`,
  };
};
