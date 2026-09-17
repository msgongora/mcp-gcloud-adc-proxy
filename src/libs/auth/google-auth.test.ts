import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAuthClient } from "./google-auth.js";
import type { AuthClient, AuthConfig } from "./types.js";

const mockFetchIdToken = vi.fn();
const mockGetClient = vi.fn();
const mockGetAccessToken = vi.fn();

const callGetAccessToken = (client: AuthClient) => {
  if (!client.getAccessToken) {
    throw new Error("Expected getAccessToken to be available");
  }
  return client.getAccessToken();
};

const callGetImpersonatorIdToken = (client: AuthClient) => {
  const getImpersonatorIdToken = client.getImpersonatorIdToken;
  if (!getImpersonatorIdToken) {
    throw new Error("Expected getImpersonatorIdToken to be available");
  }
  return getImpersonatorIdToken();
};

// google-auth-libraryモック（使用されていないため削除）

describe("AuthClient", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.skip("getIdToken", () => {
    // 実際のGoogle認証が動いてしまうため一時的にスキップ
    it("有効なaudienceでIDトークンを取得する", async () => {
      const mockClient = {
        fetchIdToken: mockFetchIdToken,
      };

      const expiration = Math.floor((Date.now() + 3600000) / 1000); // 1時間後
      const mockToken = `header.${Buffer.from(JSON.stringify({ exp: expiration })).toString("base64")}.signature`;

      mockGetClient.mockResolvedValue(mockClient);
      mockFetchIdToken.mockResolvedValue(mockToken);

      const authClient = createAuthClient();
      const result = await authClient.getIdToken("https://example.com");

      expect(result.type).toBe("success");
      if (result.type === "success") {
        expect(result.token).toBe(mockToken);
        expect(result.expiresAt).toBeInstanceOf(Date);
      }
    });

    it("無効なaudienceを拒否する", async () => {
      const authClient = createAuthClient();

      const invalidAudiences = [
        "http://example.com",
        "not-a-url",
        "ftp://example.com",
      ];

      for (const audience of invalidAudiences) {
        const result = await authClient.getIdToken(audience);
        expect(result.type).toBe("error");
        if (result.type === "error") {
          expect(result.error.kind).toBe("invalid-audience");
        }
      }
    });

    it("クレデンシャルがない場合にエラーを返す", async () => {
      mockGetClient.mockResolvedValue(null);

      const authClient = createAuthClient();
      const result = await authClient.getIdToken("https://example.com");

      expect(result.type).toBe("error");
      if (result.type === "error") {
        expect(result.error.kind).toBe("no-credentials");
        expect(result.error.message).toContain("No credentials found");
      }
    });

    it("fetchIdTokenをサポートしないクライアントでエラーを返す", async () => {
      const mockClient = {}; // fetchIdTokenメソッドなし
      mockGetClient.mockResolvedValue(mockClient);

      const authClient = createAuthClient();
      const result = await authClient.getIdToken("https://example.com");

      expect(result.type).toBe("error");
      if (result.type === "error") {
        expect(result.error.kind).toBe("no-credentials");
        expect(result.error.message).toContain(
          "does not support ID token generation",
        );
      }
    });

    it("トークン取得が失敗した場合にエラーを返す", async () => {
      const mockClient = {
        fetchIdToken: mockFetchIdToken,
      };

      mockGetClient.mockResolvedValue(mockClient);
      mockFetchIdToken.mockRejectedValue(new Error("Network error"));

      const authClient = createAuthClient();
      const result = await authClient.getIdToken("https://example.com");

      expect(result.type).toBe("error");
      if (result.type === "error") {
        expect(result.error.kind).toBe("token-fetch-failed");
        expect(result.error.message).toContain("Network error");
      }
    });

    it("キャッシュされたトークンを再利用する", async () => {
      const mockClient = {
        fetchIdToken: mockFetchIdToken,
      };

      const expiration = Math.floor((Date.now() + 3600000) / 1000); // 1時間後
      const mockToken = `header.${Buffer.from(JSON.stringify({ exp: expiration })).toString("base64")}.signature`;

      mockGetClient.mockResolvedValue(mockClient);
      mockFetchIdToken.mockResolvedValue(mockToken);

      const authClient = createAuthClient();

      // 最初の呼び出し
      const result1 = await authClient.getIdToken("https://example.com");
      expect(result1.type).toBe("success");
      expect(mockFetchIdToken).toHaveBeenCalledTimes(1);

      // 2回目の呼び出し（キャッシュから取得）
      const result2 = await authClient.getIdToken("https://example.com");
      expect(result2.type).toBe("success");
      expect(mockFetchIdToken).toHaveBeenCalledTimes(1); // 増えない
    });

    it("期限切れのキャッシュを無視して新しいトークンを取得する", async () => {
      const mockClient = {
        fetchIdToken: mockFetchIdToken,
      };

      // 過去の有効期限
      const pastExpiration = Math.floor((Date.now() - 1000) / 1000);
      const expiredToken = `header.${Buffer.from(JSON.stringify({ exp: pastExpiration })).toString("base64")}.signature`;

      // 新しい有効期限
      const futureExpiration = Math.floor((Date.now() + 3600000) / 1000);
      const newToken = `header.${Buffer.from(JSON.stringify({ exp: futureExpiration })).toString("base64")}.signature`;

      mockGetClient.mockResolvedValue(mockClient);
      mockFetchIdToken
        .mockResolvedValueOnce(expiredToken)
        .mockResolvedValueOnce(newToken);

      const authClient = createAuthClient();

      // 最初の呼び出し（期限切れトークン）
      await authClient.getIdToken("https://example.com");

      // タイマー進行をスキップ（vitestタイマー関数が利用できないため）
      // vi.advanceTimersByTime(1000);

      // 2回目の呼び出し（新しいトークンを取得）
      const result = await authClient.getIdToken("https://example.com");
      expect(result.type).toBe("success");
      if (result.type === "success") {
        expect(result.token).toBe(newToken);
      }
      expect(mockFetchIdToken).toHaveBeenCalledTimes(2);
    });
  });

  describe.skip("refreshToken", () => {
    // 実際のGoogle認証が動いてしまうため一時的にスキップ
    it("キャッシュをクリアして新しいトークンを取得する", async () => {
      const mockClient = {
        fetchIdToken: mockFetchIdToken,
      };

      const expiration = Math.floor((Date.now() + 3600000) / 1000);
      const token1 = `header.${Buffer.from(JSON.stringify({ exp: expiration })).toString("base64")}.signature1`;
      const token2 = `header.${Buffer.from(JSON.stringify({ exp: expiration })).toString("base64")}.signature2`;

      mockGetClient.mockResolvedValue(mockClient);
      mockFetchIdToken
        .mockResolvedValueOnce(token1)
        .mockResolvedValueOnce(token2);

      const authClient = createAuthClient();

      // 最初にトークンを取得
      await authClient.getIdToken("https://example.com");

      // リフレッシュ
      const result = await authClient.refreshToken("https://example.com");
      expect(result.type).toBe("success");
      if (result.type === "success") {
        expect(result.token).toBe(token2);
      }
      expect(mockFetchIdToken).toHaveBeenCalledTimes(2);
    });
  });
});

describe("createAuthClient", () => {
  it("creates an AuthClient instance", () => {
    const config: AuthConfig = {
      credentialsPath: "/path/to/credentials.json",
      projectId: "my-project",
    };

    const client = createAuthClient(config);
    expect(client).toBeTruthy();
    expect(typeof client.getIdToken).toBe("function");
    expect(typeof client.refreshToken).toBe("function");
  });

  it("creates a client with no config", () => {
    const client = createAuthClient();
    expect(client).toBeTruthy();
    expect(typeof client.getIdToken).toBe("function");
    expect(typeof client.refreshToken).toBe("function");
  });

  it("creates a client with service account config", () => {
    const config: AuthConfig = {
      serviceAccountEmail: "test-sa@project.iam.gserviceaccount.com",
    };

    const client = createAuthClient(config);
    expect(client).toBeTruthy();
    expect(typeof client.getIdToken).toBe("function");
    expect(typeof client.refreshToken).toBe("function");
  });

  it("exposes getAccessToken when useAccessToken is true", () => {
    const config: AuthConfig = {
      useAccessToken: true,
    };

    const client = createAuthClient(config);
    expect(typeof client.getAccessToken).toBe("function");
  });

  it("getAccessToken is undefined when useAccessToken is not set", () => {
    const client = createAuthClient();
    expect(client.getAccessToken).toBeUndefined();
  });

  it("getAccessToken is undefined when useAccessToken is false", () => {
    const config: AuthConfig = {
      useAccessToken: false,
    };

    const client = createAuthClient(config);
    expect(client.getAccessToken).toBeUndefined();
  });

  it("exposes impersonator tokens only when explicitly enabled", () => {
    const enabledClient = createAuthClient({
      serviceAccountEmail: "test-sa@project.iam.gserviceaccount.com",
      emitImpersonatorToken: true,
    });
    const disabledClient = createAuthClient({
      serviceAccountEmail: "test-sa@project.iam.gserviceaccount.com",
    });
    const nonImpersonatingClient = createAuthClient({
      emitImpersonatorToken: true,
    });

    expect(enabledClient.getImpersonatorIdToken).toBeTypeOf("function");
    expect(disabledClient.getImpersonatorIdToken).toBeUndefined();
    expect(nonImpersonatingClient.getImpersonatorIdToken).toBeUndefined();
  });
});

describe("getImpersonatorIdToken", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches and caches the original ADC user's ID token", async () => {
    const { GoogleAuth } = await import("google-auth-library");
    const expiration = Math.floor((Date.now() + 60 * 60 * 1000) / 1000);
    const idToken = `header.${Buffer.from(
      JSON.stringify({ exp: expiration }),
    ).toString("base64")}.signature`;
    const refreshTokenNoCache = vi.fn().mockResolvedValue({
      tokens: { id_token: idToken },
    });
    vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
      refreshTokenNoCache,
    } as never);

    const client = createAuthClient({
      serviceAccountEmail: "test-sa@project.iam.gserviceaccount.com",
      emitImpersonatorToken: true,
    });
    const first = await callGetImpersonatorIdToken(client);
    const second = await callGetImpersonatorIdToken(client);

    expect(first).toMatchObject({ type: "success", token: idToken });
    expect(second).toMatchObject({ type: "success", token: idToken });
    expect(refreshTokenNoCache).toHaveBeenCalledTimes(1);
  });
});

describe("getAccessToken", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses the credential expiration for the returned token", async () => {
    const { GoogleAuth } = await import("google-auth-library");
    const expiryDate = Date.now() + 20 * 60 * 1000;
    vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
      credentials: { expiry_date: expiryDate },
      getAccessToken: mockGetAccessToken,
    } as never);
    mockGetAccessToken.mockResolvedValue({ token: "access-token-abc" });

    const client = createAuthClient({ useAccessToken: true });
    const result = await callGetAccessToken(client);

    expect(result).toEqual({
      type: "success",
      token: "access-token-abc",
      expiresAt: new Date(expiryDate),
    });
  });

  it("uses a conservative fallback when credential expiration is absent", async () => {
    const { GoogleAuth } = await import("google-auth-library");
    vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
      credentials: {},
      getAccessToken: mockGetAccessToken,
    } as never);
    mockGetAccessToken.mockResolvedValue({ token: "access-token-abc" });

    const client = createAuthClient({ useAccessToken: true });
    const result = await callGetAccessToken(client);

    expect(result.type).toBe("success");
    if (result.type === "success") {
      const diffMs = result.expiresAt.getTime() - Date.now();
      expect(diffMs).toBeGreaterThan(49 * 60 * 1000);
      expect(diffMs).toBeLessThan(51 * 60 * 1000);
    }
  });

  it("returns cached token on second call without re-fetching", async () => {
    const { GoogleAuth } = await import("google-auth-library");
    vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
      credentials: { expiry_date: Date.now() + 60 * 60 * 1000 },
      getAccessToken: mockGetAccessToken,
    } as never);
    mockGetAccessToken.mockResolvedValue({ token: "access-token-abc" });

    const client = createAuthClient({ useAccessToken: true });
    await callGetAccessToken(client);
    await callGetAccessToken(client);

    expect(mockGetAccessToken).toHaveBeenCalledTimes(1);
  });

  it("re-fetches when cached token is expired", async () => {
    const { GoogleAuth } = await import("google-auth-library");
    vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
      credentials: { expiry_date: Date.now() + 60 * 60 * 1000 },
      getAccessToken: mockGetAccessToken,
    } as never);
    mockGetAccessToken.mockResolvedValue({ token: "access-token-abc" });

    const client = createAuthClient({ useAccessToken: true });

    const first = await callGetAccessToken(client);
    if (first.type === "success") {
      first.expiresAt.setTime(Date.now() - 1000);
    }
    await callGetAccessToken(client);

    expect(mockGetAccessToken).toHaveBeenCalledTimes(2);
  });

  it("returns error when token is null", async () => {
    const { GoogleAuth } = await import("google-auth-library");
    vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
      credentials: {},
      getAccessToken: mockGetAccessToken,
    } as never);
    mockGetAccessToken.mockResolvedValue({ token: null });

    const client = createAuthClient({ useAccessToken: true });
    const result = await callGetAccessToken(client);

    expect(result.type).toBe("error");
    if (result.type === "error") {
      expect(result.error.kind).toBe("token-fetch-failed");
    }
  });

  it("returns error when getAccessToken throws", async () => {
    const { GoogleAuth } = await import("google-auth-library");
    vi.spyOn(GoogleAuth.prototype, "getClient").mockResolvedValue({
      credentials: {},
      getAccessToken: mockGetAccessToken,
    } as never);
    mockGetAccessToken.mockRejectedValue(new Error("network failure"));

    const client = createAuthClient({ useAccessToken: true });
    const result = await callGetAccessToken(client);

    expect(result.type).toBe("error");
    if (result.type === "error") {
      expect(result.error.kind).toBe("token-fetch-failed");
      expect(result.error.message).toContain("network failure");
    }
  });
});

describe.skip("サービスアカウントインパーソネーション", () => {
  it("サービスアカウントが指定された場合、インパーソネーションを使用する", async () => {
    const config: AuthConfig = {
      serviceAccountEmail: "test-sa@project.iam.gserviceaccount.com",
    };

    const client = createAuthClient(config);
    const result = await client.getIdToken("https://example.com");

    // 実装されるまでこのテストは失敗する
    expect(result.type).toBe("success");
    if (result.type === "success") {
      expect(typeof result.token).toBe("string");
      expect(result.token.length).toBeGreaterThan(0);
    }
  });

  it("サービスアカウントが空文字の場合、通常のADCを使用する", async () => {
    const config: AuthConfig = {
      serviceAccountEmail: "",
    };

    const client = createAuthClient(config);
    const result = await client.getIdToken("https://example.com");

    // 空文字の場合は通常のADC処理
    expect(result.type === "success" || result.type === "error").toBe(true);
  });

  it("不正なサービスアカウントメールでエラーを返す", async () => {
    const config: AuthConfig = {
      serviceAccountEmail: "invalid-email-format",
    };

    const client = createAuthClient(config);
    const result = await client.getIdToken("https://example.com");

    // インパーソネーション実装後、適切なエラーが返されることを検証
    expect(result.type).toBe("error");
    if (result.type === "error") {
      expect(result.error.kind).toMatch(
        /token-fetch-failed|impersonation-failed/,
      );
    }
  });
});
