import type {
  JSONRPCMessage,
  JSONRPCRequest,
  JSONRPCResponse,
} from "@modelcontextprotocol/sdk/types.js";
import type { AuthClient } from "../../libs/auth/types.js";
import type { HttpClient } from "../../libs/http/types.js";

export type McpProxy = {
  handleRequest: (request: JSONRPCRequest) => Promise<JSONRPCResponse>;
  handleMessage: (message: JSONRPCMessage) => Promise<JSONRPCMessage>;
};

export type SessionManager = {
  getSessionId(): string | null;
  setSessionId(sessionId: string): void;
  clearSession(): void;
};

export type ProxyConfig = {
  targetUrl: string;
  timeout: number;
  authClient: AuthClient;
  httpClient: HttpClient;
  sessionManager: SessionManager;
  audiences?: string;
  useAccessToken?: boolean;
  extraHeaders?: Record<string, string>;
};

export type ProxyOptions = {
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
