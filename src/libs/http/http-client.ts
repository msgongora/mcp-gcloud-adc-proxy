import { logger } from "../logging/logger.js";
import type {
  HttpClient,
  HttpError,
  HttpRequestConfig,
  HttpResponse,
  StreamChunk,
} from "./types.js";

const extractHeaders = (headers: Headers): Record<string, string> => {
  const result: Record<string, string> = {};
  headers.forEach((value, key) => {
    result[key] = value;
  });
  return result;
};

const safeReadResponseText = async (response: Response): Promise<string> => {
  try {
    return await response.text();
  } catch {
    return "";
  }
};

const isSseResponse = (
  responseText: string,
  responseHeaders: Record<string, string>,
): boolean => {
  return (
    responseHeaders["content-type"]?.includes("text/event-stream") === true ||
    /(^|\r?\n)data:/.test(responseText)
  );
};

const parseSseMessages = (responseText: string): unknown[] => {
  return responseText.split(/\r?\n\r?\n/).flatMap((event) => {
    const payload = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).replace(/^ /, ""))
      .join("\n");

    if (!payload) {
      return [];
    }

    try {
      return [JSON.parse(payload)];
    } catch {
      return [];
    }
  });
};

const hasJsonRpcId = (message: unknown): message is Record<string, unknown> => {
  return typeof message === "object" && message !== null && "id" in message;
};

const maxRedirects = 5;

type FetchResult =
  | { type: "success"; response: Response }
  | { type: "error"; error: HttpError };

type RedirectTarget =
  | { type: "follow"; url: string }
  | { type: "error"; error: HttpError };

const isRedirectStatus = (status: number): boolean =>
  status >= 300 && status < 400;

const parseUrl = (value: string, base: string): URL | null => {
  try {
    return new URL(value, base);
  } catch {
    return null;
  }
};

const discardBody = async (response: Response): Promise<void> => {
  try {
    await response.body?.cancel();
  } catch {
    return;
  }
};

const resolveRedirectTarget = (
  currentUrl: string,
  response: Response,
  redirects: number,
): RedirectTarget => {
  const location = response.headers.get("location");
  if (!location) {
    return {
      type: "error",
      error: {
        kind: "redirect-blocked",
        status: response.status,
        location: null,
        message: `Redirect response ${response.status} has no Location header`,
      },
    };
  }

  const target = parseUrl(location, currentUrl);
  const current = parseUrl(currentUrl, currentUrl);
  if (!target || !current || target.origin !== current.origin) {
    const resolvedLocation = target?.toString() ?? location;
    return {
      type: "error",
      error: {
        kind: "redirect-blocked",
        status: response.status,
        location: resolvedLocation,
        message: `Refusing redirect to ${resolvedLocation}: only same-origin redirects are followed`,
      },
    };
  }

  if (redirects >= maxRedirects) {
    return {
      type: "error",
      error: {
        kind: "redirect-blocked",
        status: response.status,
        location: target.toString(),
        message: `Too many redirects (more than ${maxRedirects})`,
      },
    };
  }

  return { type: "follow", url: target.toString() };
};

const fetchWithSameOriginRedirects = async (
  url: string,
  init: RequestInit,
  redirects = 0,
): Promise<FetchResult> => {
  const response = await fetch(url, init);
  if (!isRedirectStatus(response.status)) {
    return { type: "success", response };
  }

  await discardBody(response);
  const target = resolveRedirectTarget(url, response, redirects);
  if (target.type === "error") {
    logger.warn({ error: target.error }, "Blocked HTTP redirect");
    return target;
  }

  return fetchWithSameOriginRedirects(target.url, init, redirects + 1);
};

const sendPost = (
  config: HttpRequestConfig,
  signal: AbortSignal,
): Promise<FetchResult> =>
  fetchWithSameOriginRedirects(config.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...config.headers,
    },
    body: JSON.stringify(config.body),
    signal,
    redirect: "manual",
  });

const post = async (config: HttpRequestConfig): Promise<HttpResponse> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeout);

  logger.info(
    { url: config.url, headers: Object.keys(config.headers) },
    "Sending HTTP request",
  );

  try {
    const fetchResult = await sendPost(config, controller.signal);

    clearTimeout(timeoutId);

    if (fetchResult.type === "error") {
      return fetchResult;
    }

    const response = fetchResult.response;
    const responseHeaders = extractHeaders(response.headers);

    if (!response.ok) {
      const errorBody = await safeReadResponseText(response);
      return {
        type: "error",
        error: {
          kind: "http-error",
          status: response.status,
          message: `HTTP ${response.status} ${response.statusText}`,
          body: errorBody,
        },
      };
    }

    const responseText = await response.text();
    let data: unknown;

    try {
      if (isSseResponse(responseText, responseHeaders)) {
        const messages = parseSseMessages(responseText);
        const jsonRpcResponse = [...messages].reverse().find(hasJsonRpcId);
        data = jsonRpcResponse ?? messages.at(-1);

        if (data === undefined) {
          return {
            type: "error",
            error: {
              kind: "parse-error",
              message: "SSE format but no data found",
              body: responseText,
            },
          };
        }
      } else {
        data = JSON.parse(responseText);
      }
    } catch (parseError) {
      return {
        type: "error",
        error: {
          kind: "parse-error",
          message: "Failed to parse response as JSON",
          body: responseText,
          parseError:
            parseError instanceof Error
              ? parseError.message
              : String(parseError),
        },
      };
    }

    return {
      type: "success",
      data,
      status: response.status,
      headers: responseHeaders,
    };
  } catch (error) {
    clearTimeout(timeoutId);

    if (error instanceof Error) {
      if (error.name === "AbortError") {
        return {
          type: "error",
          error: {
            kind: "timeout",
            message: `Request timed out after ${config.timeout}ms`,
          },
        };
      }

      return {
        type: "error",
        error: {
          kind: "network-error",
          message: error.message,
          originalError: error,
        },
      };
    }

    return {
      type: "error",
      error: {
        kind: "network-error",
        message: "Unknown network error",
        originalError: error,
      },
    };
  }
};

async function* postStream(
  config: HttpRequestConfig,
): AsyncIterable<StreamChunk> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), config.timeout);

  logger.info(
    { url: config.url, headers: Object.keys(config.headers) },
    "Sending HTTP stream request",
  );

  try {
    const fetchResult = await sendPost(config, controller.signal);

    clearTimeout(timeoutId);

    if (fetchResult.type === "error") {
      yield fetchResult;
      return;
    }

    const response = fetchResult.response;

    if (!response.ok) {
      const errorBody = await safeReadResponseText(response);
      yield {
        type: "error",
        error: {
          kind: "http-error",
          status: response.status,
          message: `HTTP ${response.status} ${response.statusText}`,
          body: errorBody,
        },
      };
      return;
    }

    if (!response.body) {
      yield {
        type: "error",
        error: {
          kind: "network-error",
          message: "Response body is null",
        },
      };
      return;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();

        if (done) {
          if (buffer.trim()) {
            yield {
              type: "data",
              data: buffer,
              isLast: true,
            };
          }
          break;
        }

        buffer += decoder.decode(value, { stream: true });

        // 行ごとに分割してストリーミング
        const lines = buffer.split("\n");
        buffer = lines.pop() || ""; // 最後の不完全な行は保持

        for (const line of lines) {
          if (line.trim()) {
            yield {
              type: "data",
              data: line,
              isLast: false,
            };
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  } catch (error) {
    clearTimeout(timeoutId);

    if (error instanceof Error && error.name === "AbortError") {
      yield {
        type: "error",
        error: {
          kind: "timeout",
          message: `Request timed out after ${config.timeout}ms`,
        },
      };
      return;
    }

    yield {
      type: "error",
      error: {
        kind: "network-error",
        message:
          error instanceof Error ? error.message : "Unknown network error",
        originalError: error,
      },
    };
  }
}

export function createHttpClient(): HttpClient {
  return {
    post,
    postStream,
  };
}
