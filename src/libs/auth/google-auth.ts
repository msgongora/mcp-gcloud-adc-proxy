import { GoogleAuth } from "google-auth-library";
import { logger } from "../logging/logger.js";
import type {
  AuthClient,
  AuthConfig,
  GetAccessTokenResult,
  GetIdTokenResult,
  TokenCache,
} from "./types.js";

type AccessTokenCache = {
  token: string;
  expiresAt: Date;
} | null;

type GoogleAuthState = {
  googleAuth: GoogleAuth;
  tokenCache: TokenCache;
  accessTokenCache: AccessTokenCache;
  impersonatorTokenCache: TokenCache;
  serviceAccountEmail?: string;
  includeEmail: boolean;
  emitImpersonatorToken: boolean;
};

const impersonatorCacheKey = "impersonator";

const isValidAudience = (
  audience: string,
  serviceAccountEmail?: string,
): boolean => {
  // サービスアカウントインパーソネーション使用時は、Client IDなどの非URL形式も許可
  if (serviceAccountEmail) {
    return audience.trim().length > 0;
  }

  // 通常のADC使用時はHTTPS URLのみ許可
  try {
    const url = new URL(audience);
    return url.protocol === "https:";
  } catch {
    return false;
  }
};

const getCachedToken = (state: GoogleAuthState, audience: string) => {
  return state.tokenCache[audience];
};

const isTokenValid = (expiresAt: Date): boolean => {
  const now = new Date();
  const buffer = 5 * 60 * 1000; // 5分のバッファ
  return expiresAt.getTime() - now.getTime() > buffer;
};

const extractTokenExpiration = (token: string): Date => {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) {
      return new Date(Date.now() + 60 * 60 * 1000);
    }

    const payloadPart = parts[1];
    if (!payloadPart) {
      return new Date(Date.now() + 60 * 60 * 1000);
    }

    const payload = JSON.parse(Buffer.from(payloadPart, "base64").toString());
    const exp = payload.exp;
    if (typeof exp === "number") {
      return new Date(exp * 1000);
    }
  } catch {
    // JWTの解析に失敗した場合はデフォルトの有効期限を設定
  }

  // デフォルトで1時間の有効期限
  return new Date(Date.now() + 60 * 60 * 1000);
};

const fetchTokenWithImpersonation = async (
  state: GoogleAuthState,
  audience: string,
): Promise<GetIdTokenResult> => {
  try {
    const serviceAccountEmail = state.serviceAccountEmail;
    if (!serviceAccountEmail) {
      return {
        type: "error",
        error: {
          kind: "impersonation-failed",
          message: "Service account email is required for impersonation",
        },
      };
    }

    logger.debug(
      { serviceAccountEmail, audience },
      "Fetching ID token via service account impersonation",
    );

    // ADCからアクセストークンを取得
    const client = await state.googleAuth.getClient();
    if (!client) {
      return {
        type: "error",
        error: {
          kind: "no-credentials",
          message:
            'No credentials found. Please run "gcloud auth application-default login" or set GOOGLE_APPLICATION_CREDENTIALS environment variable.',
        },
      };
    }

    const accessTokenResponse = await client.getAccessToken();
    if (!accessTokenResponse.token) {
      return {
        type: "error",
        error: {
          kind: "impersonation-failed",
          message: "Failed to get access token from ADC",
        },
      };
    }

    // IAM Credentials API を使用してIDトークンを生成
    const url = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${serviceAccountEmail}:generateIdToken`;
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessTokenResponse.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        audience,
        includeEmail: state.includeEmail,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      logger.error(
        {
          serviceAccountEmail,
          status: response.status,
          error: errorText,
        },
        "Failed to generate ID token via impersonation",
      );
      return {
        type: "error",
        error: {
          kind: "impersonation-failed",
          message: `Failed to generate ID token for service account ${serviceAccountEmail}: ${response.status} ${errorText}`,
        },
      };
    }

    const data = (await response.json()) as { token: string };
    const idToken = data.token;

    if (!idToken || typeof idToken !== "string") {
      return {
        type: "error",
        error: {
          kind: "invalid-token",
          message: "Failed to retrieve a valid ID token from impersonation",
        },
      };
    }

    const expiresAt = extractTokenExpiration(idToken);

    state.tokenCache[audience] = {
      token: idToken,
      expiresAt,
    };

    logger.debug(
      { audience, expiresAt, serviceAccountEmail },
      "Successfully fetched and cached impersonated ID token",
    );

    return {
      type: "success",
      token: idToken,
      expiresAt,
    };
  } catch (error) {
    logger.error(
      {
        serviceAccountEmail: state.serviceAccountEmail,
        audience,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      "Failed to fetch ID token via impersonation",
    );
    return {
      type: "error",
      error: {
        kind: "impersonation-failed",
        message: `Failed to fetch ID token via impersonation: ${error instanceof Error ? error.message : "Unknown error"}`,
      },
    };
  }
};

const fetchNewToken = async (
  state: GoogleAuthState,
  audience: string,
): Promise<GetIdTokenResult> => {
  try {
    logger.debug({ audience }, "Fetching new ID token from Google Auth");

    // サービスアカウントインパーソネーションが指定されている場合
    if (state.serviceAccountEmail && state.serviceAccountEmail.trim() !== "") {
      logger.debug(
        { serviceAccount: state.serviceAccountEmail },
        "Using service account impersonation",
      );
      return await fetchTokenWithImpersonation(state, audience);
    }

    // 通常のADC処理
    const client = await state.googleAuth.getClient();

    if (!client) {
      logger.warn("No Google Auth client available");
      return {
        type: "error",
        error: {
          kind: "no-credentials",
          message:
            'No credentials found. Please run "gcloud auth application-default login" or set GOOGLE_APPLICATION_CREDENTIALS environment variable.',
        },
      };
    }

    if (!("fetchIdToken" in client)) {
      logger.warn("Google Auth client does not support ID token generation");
      return {
        type: "error",
        error: {
          kind: "no-credentials",
          message:
            "The authenticated client does not support ID token generation.",
        },
      };
    }

    const idToken = await (
      client as { fetchIdToken: (audience: string) => Promise<string> }
    ).fetchIdToken(audience);

    if (!idToken || typeof idToken !== "string") {
      logger.warn("Failed to retrieve valid ID token");
      return {
        type: "error",
        error: {
          kind: "invalid-token",
          message: "Failed to retrieve a valid ID token.",
        },
      };
    }

    const expiresAt = extractTokenExpiration(idToken);

    state.tokenCache[audience] = {
      token: idToken,
      expiresAt,
    };

    logger.debug(
      { audience, expiresAt },
      "Successfully fetched and cached new ID token",
    );

    return {
      type: "success",
      token: idToken,
      expiresAt,
    };
  } catch (error) {
    logger.error(
      {
        audience,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      "Failed to fetch ID token",
    );
    return {
      type: "error",
      error: {
        kind: "token-fetch-failed",
        message: `Failed to fetch ID token: ${error instanceof Error ? error.message : "Unknown error"}`,
      },
    };
  }
};

const getIdToken = async (
  state: GoogleAuthState,
  audience: string,
): Promise<GetIdTokenResult> => {
  logger.debug({ audience }, "Getting ID token");

  if (!isValidAudience(audience, state.serviceAccountEmail)) {
    logger.warn({ audience }, "Invalid audience provided");
    return {
      type: "error",
      error: {
        kind: "invalid-audience",
        message: state.serviceAccountEmail
          ? `Invalid audience: ${audience}. Must be a non-empty string.`
          : `Invalid audience: ${audience}. Must be a valid HTTPS URL.`,
      },
    };
  }

  const cached = getCachedToken(state, audience);
  if (cached && isTokenValid(cached.expiresAt)) {
    logger.debug({ audience }, "Using cached token");
    return {
      type: "success",
      token: cached.token,
      expiresAt: cached.expiresAt,
    };
  }

  logger.debug({ audience }, "Fetching new token");
  return fetchNewToken(state, audience);
};

const refreshToken = async (
  state: GoogleAuthState,
  audience: string,
): Promise<GetIdTokenResult> => {
  logger.debug({ audience }, "Refreshing token");
  delete state.tokenCache[audience];
  return getIdToken(state, audience);
};

const fetchImpersonatorIdToken = async (
  state: GoogleAuthState,
): Promise<GetIdTokenResult> => {
  try {
    const client = await state.googleAuth.getClient();
    if (!("refreshTokenNoCache" in client)) {
      return {
        type: "error",
        error: {
          kind: "no-credentials",
          message:
            "ADC is not a user credential; cannot obtain an impersonator ID token.",
        },
      };
    }

    const refreshTokenNoCache = (
      client as unknown as {
        refreshTokenNoCache: () => Promise<{
          tokens: { id_token?: string };
        }>;
      }
    ).refreshTokenNoCache.bind(client);
    const { tokens } = await refreshTokenNoCache();
    const idToken = tokens.id_token;

    if (!idToken) {
      return {
        type: "error",
        error: {
          kind: "invalid-token",
          message: "Refresh response did not include an ID token.",
        },
      };
    }

    const expiresAt = extractTokenExpiration(idToken);
    state.impersonatorTokenCache[impersonatorCacheKey] = {
      token: idToken,
      expiresAt,
    };

    return { type: "success", token: idToken, expiresAt };
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : "Unknown error" },
      "Failed to fetch impersonator ID token",
    );
    return {
      type: "error",
      error: {
        kind: "token-fetch-failed",
        message: `Failed to fetch impersonator ID token: ${error instanceof Error ? error.message : "Unknown error"}`,
      },
    };
  }
};

const getImpersonatorIdToken = async (
  state: GoogleAuthState,
): Promise<GetIdTokenResult> => {
  const cached = state.impersonatorTokenCache[impersonatorCacheKey];
  if (cached && isTokenValid(cached.expiresAt)) {
    return {
      type: "success",
      token: cached.token,
      expiresAt: cached.expiresAt,
    };
  }

  return fetchImpersonatorIdToken(state);
};

const fetchNewAccessToken = async (
  state: GoogleAuthState,
): Promise<GetAccessTokenResult> => {
  try {
    logger.debug("Fetching new access token from Google Auth");

    const client = await state.googleAuth.getClient();

    if (!client) {
      return {
        type: "error",
        error: {
          kind: "no-credentials",
          message:
            'No credentials found. Please run "gcloud auth application-default login" or set GOOGLE_APPLICATION_CREDENTIALS environment variable.',
        },
      };
    }

    const response = await (
      client as { getAccessToken: () => Promise<{ token?: string | null }> }
    ).getAccessToken();

    if (!response.token) {
      return {
        type: "error",
        error: {
          kind: "token-fetch-failed",
          message: "Failed to retrieve access token: empty response",
        },
      };
    }

    const credentialExpiry = client.credentials.expiry_date;
    const expiresAt = new Date(
      typeof credentialExpiry === "number" && Number.isFinite(credentialExpiry)
        ? credentialExpiry
        : Date.now() + 50 * 60 * 1000,
    );

    state.accessTokenCache = { token: response.token, expiresAt };

    logger.debug({ expiresAt }, "Successfully fetched and cached access token");

    return { type: "success", token: response.token, expiresAt };
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : "Unknown error" },
      "Failed to fetch access token",
    );
    return {
      type: "error",
      error: {
        kind: "token-fetch-failed",
        message: `Failed to fetch access token: ${error instanceof Error ? error.message : "Unknown error"}`,
      },
    };
  }
};

const getAccessToken = async (
  state: GoogleAuthState,
): Promise<GetAccessTokenResult> => {
  logger.debug("Getting access token");

  const cached = state.accessTokenCache;
  if (cached && isTokenValid(cached.expiresAt)) {
    logger.debug("Using cached access token");
    return {
      type: "success",
      token: cached.token,
      expiresAt: cached.expiresAt,
    };
  }

  logger.debug("Fetching new access token");
  return fetchNewAccessToken(state);
};

const createGoogleAuthState = (config: AuthConfig = {}): GoogleAuthState => {
  const authOptions: {
    scopes: string[];
    keyFilename?: string;
    projectId?: string;
  } = {
    scopes:
      config.serviceAccountEmail || config.useAccessToken
        ? ["https://www.googleapis.com/auth/cloud-platform"]
        : [],
  };

  if (config.credentialsPath) {
    authOptions.keyFilename = config.credentialsPath;
  }

  if (config.projectId) {
    authOptions.projectId = config.projectId;
  }

  return {
    googleAuth: new GoogleAuth(authOptions),
    tokenCache: {},
    accessTokenCache: null,
    impersonatorTokenCache: {},
    includeEmail: config.includeEmail ?? true,
    emitImpersonatorToken: config.emitImpersonatorToken ?? false,
    ...(config.serviceAccountEmail && {
      serviceAccountEmail: config.serviceAccountEmail,
    }),
  };
};

export function createAuthClient(config: AuthConfig = {}): AuthClient {
  logger.debug({ config }, "Creating Google Auth client");
  const state = createGoogleAuthState(config);

  return {
    getIdToken: (audience: string) => getIdToken(state, audience),
    refreshToken: (audience: string) => refreshToken(state, audience),
    ...(config.useAccessToken && {
      getAccessToken: () => getAccessToken(state),
    }),
    ...(state.emitImpersonatorToken && state.serviceAccountEmail
      ? { getImpersonatorIdToken: () => getImpersonatorIdToken(state) }
      : {}),
  };
}
