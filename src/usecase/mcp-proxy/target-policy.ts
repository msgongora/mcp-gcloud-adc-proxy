import { isLoopbackHost } from "../../libs/http/url.js";

type TargetPolicyError =
  | { kind: "invalid-url"; message: string }
  | { kind: "insecure-scheme"; message: string };

type TargetPolicyResult =
  | { type: "success"; url: URL }
  | { type: "error"; error: TargetPolicyError };

type TargetPolicyInput = {
  url: string;
};

const parseUrl = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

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

  return { type: "success", url };
};
