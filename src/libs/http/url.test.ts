import { describe, expect, it } from "vitest";
import { isLoopbackHost, matchesHostSuffix } from "./url.js";

describe("matchesHostSuffix", () => {
  it.each([
    "googleapis.com",
    "developerknowledge.googleapis.com",
    "a.b.googleapis.com",
  ])("matches %s against googleapis.com", (hostname) => {
    expect(matchesHostSuffix(hostname, "googleapis.com")).toBe(true);
  });

  it.each(["evilgoogleapis.com", "googleapis.com.evil.com", "googleapis.co"])(
    "does not match %s against googleapis.com",
    (hostname) => {
      expect(matchesHostSuffix(hostname, "googleapis.com")).toBe(false);
    },
  );
});

describe("isLoopbackHost", () => {
  it.each(["localhost", "127.0.0.1", "127.10.20.30", "[::1]"])(
    "treats %s as loopback",
    (hostname) => {
      expect(isLoopbackHost(hostname)).toBe(true);
    },
  );

  it.each([
    "example.com",
    "localhost.example.com",
    "127.0.0.1.example.com",
    "128.0.0.1",
    "10.0.0.1",
    "[::2]",
  ])("does not treat %s as loopback", (hostname) => {
    expect(isLoopbackHost(hostname)).toBe(false);
  });
});
