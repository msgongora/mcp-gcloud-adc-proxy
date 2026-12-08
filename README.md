# mcp-gcloud-adc-proxy

[日本語](./README_ja.md)

An auth proxy for accessing remote MCP servers using Google Cloud Application Default Credentials (ADC)

## Overview

This tool runs as a stdio MCP server and forwards all requests to a remote MCP server, automatically attaching an `Authorization` header with a Google Cloud Application Default Credentials (ADC) token.

It allows you to connect to remote MCP servers hosted on IAM-protected services such as Cloud Run.

## Usage

### Prerequisites

You need to configure Google Cloud authentication. Choose one of the following methods:

```bash
# Method 1: User authentication using gcloud CLI
gcloud auth application-default login

# Method 2: Using service account key
export GOOGLE_APPLICATION_CREDENTIALS="path/to/service-account.json"
```

See the [Google Cloud documentation](https://cloud.google.com/docs/authentication/provide-credentials-adc) for more details.

### Basic Usage

```bash
# Start MCP proxy
npx mcp-gcloud-adc-proxy --url https://your-cloud-run-service.run.app

# With service account impersonation
npx mcp-gcloud-adc-proxy --url https://your-cloud-run-service.run.app --impersonate-service-account sa@project.iam.gserviceaccount.com

# With custom audience (different host requires --allow-audience-mismatch)
npx mcp-gcloud-adc-proxy --url https://mcp.example.com --audiences https://your-cloud-run-service.run.app --allow-audience-mismatch
```

The `--url` must use HTTPS. Plain HTTP is accepted only for loopback hosts
(`localhost`, `127.0.0.0/8` and `[::1]`), for example
`--url http://localhost:3000` during local development.

Redirects are followed only when they stay on the same origin (same scheme,
host and port), up to five hops. A redirect to another origin, including an
HTTPS-to-HTTP downgrade, fails the request so that credentials and forwarded
headers never reach a host you did not pass to `--url`.

### Service Account Impersonation

You can use service account impersonation to generate ID tokens for a specific service account instead of using the default ADC credentials:

```bash
npx mcp-gcloud-adc-proxy \
  --url https://your-cloud-run-service.run.app \
  --impersonate-service-account your-sa@your-project.iam.gserviceaccount.com
```

**Requirements:**
- The ADC principal must have the `roles/iam.serviceAccountTokenCreator` role on the target service account
- The target service account must have the necessary permissions to access the remote MCP server

#### Forwarding the original user's identity

When impersonation is enabled and `--forward-impersonator-token` is passed,
the proxy attaches an `X-Impersonator-Id-Token` header containing an ID token
for the original ADC user. The impersonated service account token remains in the
`Authorization` header.

```bash
npx mcp-gcloud-adc-proxy \
  --url https://your-cloud-run-service.run.app \
  --impersonate-service-account your-sa@your-project.iam.gserviceaccount.com \
  --forward-impersonator-token
```

This option is disabled by default. The additional header is available only when
ADC uses user credentials, such as credentials created by
`gcloud auth application-default login`. If the original user's token cannot be
obtained, the request continues without the header.

Because the header carries a Google-signed token for your user account, the
proxy only forwards it under these conditions, and otherwise fails at startup:

- `--impersonate-service-account` is also set.
- `--url` uses HTTPS (loopback hosts are not exempt).
- The host is a Cloud Run host (`*.run.app`), or its exact name is passed to
  `--impersonator-token-host` (repeatable), for example a custom domain:

```bash
npx mcp-gcloud-adc-proxy \
  --url https://mcp.example.com/mcp \
  --impersonate-service-account your-sa@your-project.iam.gserviceaccount.com \
  --forward-impersonator-token \
  --impersonator-token-host mcp.example.com
```

The proxy prints a warning to stderr at startup whenever forwarding is enabled.

#### Server contract for `X-Impersonator-Id-Token`

The token is not bound to your server: its audience is the OAuth client ID
used by `gcloud auth application-default login`, and it stays valid for up to
an hour. Anyone who receives it can replay it to any service that accepts that
audience. A server that reads this header must:

- Authenticate the request with the `Authorization` header first, and accept
  `X-Impersonator-Id-Token` only alongside a valid ID token for the expected
  service account. Never treat it as authentication on its own.
- Verify the token signature against Google's public keys, and check `iss`
  (`https://accounts.google.com`), `aud` (the expected ADC client ID), `exp`
  and `email_verified` before trusting the `email` claim.
- Never log, store or forward the token. Log only the verified email.
- Reject requests where the header is present but invalid, rather than
  falling back to the service-account identity silently.

### Google APIs (access-token mode)

Google-hosted MCP endpoints on `googleapis.com` accept OAuth2 access tokens
instead of ID tokens. Pass `--access-token` to send the ADC access token
(`cloud-platform` scope) in the `Authorization` header:

```bash
npx mcp-gcloud-adc-proxy \
  --url https://developerknowledge.googleapis.com/mcp \
  --access-token \
  --header X-goog-user-project=my-project
```

That token can act as you on any Google Cloud API, so access-token mode only
sends it to `googleapis.com` and its subdomains. Any other host fails at
startup. If you run a server that really needs your access token, allow its
exact host name with `--unsafe-access-token-host` (repeatable). HTTPS is still
required unless the host is a loopback address:

```bash
npx mcp-gcloud-adc-proxy \
  --url https://mcp.internal.example.com/mcp \
  --access-token \
  --unsafe-access-token-host mcp.internal.example.com
```

### Custom Audience

By default, the target URL is used as the audience for the ID token. You can override this with the `--audiences` option:

```bash
npx mcp-gcloud-adc-proxy \
  --url https://your-cloud-run-service.run.app/mcp \
  --audiences https://your-cloud-run-service.run.app
```

The ID token is sent to the `--url` host, and it is valid for whatever service
accepts its audience. If the audience names a different host, the `--url` host
receives a token it could replay against that other service. For that reason,
an `--audiences` value must have the same host as `--url`, unless you pass
`--allow-audience-mismatch`. The same applies when the audience is not a URL
at all. Typical cases that need the flag:

- A custom domain or external HTTPS load balancer in front of Cloud Run, where
  `--url` is the custom domain and the audience is the `*.run.app` URL or a
  custom audience configured on the service.
- Identity-Aware Proxy (IAP), where the audience is the IAP OAuth client ID
  (for example `123-abc.apps.googleusercontent.com`) and you impersonate a
  service account.

```bash
npx mcp-gcloud-adc-proxy \
  --url https://mcp.example.com/mcp \
  --audiences https://your-cloud-run-service.run.app \
  --allow-audience-mismatch
```

The check does not apply when `--audiences` is omitted, when `--url` is a
loopback host (`localhost`, `127.0.0.0/8`, `[::1]`), or in `--access-token`
mode.

### Setup to Claude Code

```bash
# Add to user scope (available across all projects)
claude mcp add foobar -s user -- npx -y mcp-gcloud-adc-proxy -u https://foobar.run.app

# Or add to project scope to share with your team
claude mcp add foobar -s project -- npx -y mcp-gcloud-adc-proxy -u https://foobar.run.app

# With service account impersonation
claude mcp add foobar -s user -- npx -y mcp-gcloud-adc-proxy -u https://foobar.run.app --impersonate-service-account sa@project.iam.gserviceaccount.com
```

## License

Apache 2.0 License
