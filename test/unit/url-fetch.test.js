import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  APPROVED_FETCH_HOSTS_KEY,
  addApprovedFetchHost,
  ensureFetchHostApproved,
  isApprovedFetchHost,
  readApprovedFetchHosts,
  writeApprovedFetchHosts,
} from "../../src/url-fetch/approved-fetch-hosts.js";
import {
  classifyOpenUrl,
  githubContentsApiUrl,
  githubRawContentUrl,
  parseGithubFileUrl,
  tokenAllowedFor,
} from "../../src/url-fetch/github-url.js";
import {
  authorizationAllowedForFetchUrl,
  fileNameFromUrl,
  isAllowedFetchContentType,
  isAuthGatedHost,
  isBlockedFetchHost,
  isTrustedUrlFetchSender,
  isUrlFetchMessage,
  makeUrlFetchMessage,
  parseHttpsUrl,
  unwrapIpv4MappedHost,
} from "../../src/url-fetch/url-fetch-api.js";

describe("url-fetch-api", () => {
  it("accepts https URLs only", () => {
    assert.equal(
      parseHttpsUrl("https://example.com/a.md")?.hostname,
      "example.com",
    );
    assert.equal(parseHttpsUrl("http://example.com/a.md"), null);
    assert.equal(parseHttpsUrl("javascript:alert(1)"), null);
    assert.equal(parseHttpsUrl("https://user:pass@example.com/a.md"), null);
  });

  it("blocks localhost, private, and link-local hosts", () => {
    assert.equal(isBlockedFetchHost("localhost"), true);
    assert.equal(isBlockedFetchHost("foo.local"), true);
    assert.equal(isBlockedFetchHost("127.0.0.1"), true);
    assert.equal(isBlockedFetchHost("10.0.0.5"), true);
    assert.equal(isBlockedFetchHost("192.168.1.1"), true);
    assert.equal(isBlockedFetchHost("172.16.0.1"), true);
    assert.equal(isBlockedFetchHost("169.254.1.1"), true);
    assert.equal(isBlockedFetchHost("::1"), true);
    assert.equal(isBlockedFetchHost("fe80::1"), true);
    assert.equal(isBlockedFetchHost("fc00::1"), true);
    assert.equal(isBlockedFetchHost("example.com"), false);
    assert.equal(parseHttpsUrl("https://127.0.0.1/a.md"), null);
    assert.equal(parseHttpsUrl("https://localhost/a.md"), null);
  });

  it("blocks IPv4-mapped IPv6 loopback and private addresses", () => {
    assert.equal(unwrapIpv4MappedHost("::ffff:127.0.0.1"), "127.0.0.1");
    assert.equal(unwrapIpv4MappedHost("::ffff:7f00:1"), "127.0.0.1");
    assert.equal(
      unwrapIpv4MappedHost("0:0:0:0:0:ffff:169.254.169.254"),
      "169.254.169.254",
    );
    assert.equal(unwrapIpv4MappedHost("::ffff:a9fe:a9fe"), "169.254.169.254");
    assert.equal(isBlockedFetchHost("::ffff:127.0.0.1"), true);
    assert.equal(isBlockedFetchHost("::ffff:7f00:1"), true);
    assert.equal(isBlockedFetchHost("::ffff:169.254.169.254"), true);
    assert.equal(isBlockedFetchHost("::ffff:10.0.0.1"), true);
    assert.equal(isBlockedFetchHost("::ffff:192.168.0.1"), true);
    assert.equal(isBlockedFetchHost("::ffff:8.8.8.8"), false);
    assert.equal(parseHttpsUrl("https://[::ffff:127.0.0.1]/a.md"), null);
    assert.equal(
      parseHttpsUrl("https://[::ffff:169.254.169.254]/latest/meta-data"),
      null,
    );
  });

  it("blocks trailing-dot localhost names and extra non-public IPv4 ranges", () => {
    assert.equal(isBlockedFetchHost("localhost."), true);
    assert.equal(isBlockedFetchHost("foo.local."), true);
    assert.equal(isBlockedFetchHost("printer.localhost."), true);
    assert.equal(parseHttpsUrl("https://localhost./a.md"), null);
    assert.equal(
      parseHttpsUrl("https://example.com./a.md")?.hostname,
      "example.com.",
    );
    assert.equal(isBlockedFetchHost("100.64.0.1"), true);
    assert.equal(isBlockedFetchHost("192.0.0.1"), true);
    assert.equal(isBlockedFetchHost("198.18.0.1"), true);
    assert.equal(isBlockedFetchHost("198.19.255.1"), true);
    assert.equal(isBlockedFetchHost("224.0.0.1"), true);
    assert.equal(isBlockedFetchHost("255.255.255.255"), true);
    assert.equal(isBlockedFetchHost("8.8.8.8"), false);
    assert.equal(isBlockedFetchHost("example.com."), false);
  });

  it("blocks IPv6 forms that embed loopback or private IPv4", () => {
    assert.equal(isBlockedFetchHost("::"), true);
    assert.equal(isBlockedFetchHost("[::]"), true);
    assert.equal(isBlockedFetchHost("::7f00:1"), true);
    assert.equal(isBlockedFetchHost("::127.0.0.1"), true);
    assert.equal(isBlockedFetchHost("64:ff9b::7f00:1"), true);
    assert.equal(isBlockedFetchHost("64:ff9b::127.0.0.1"), true);
    assert.equal(isBlockedFetchHost("2002:7f00:1::"), true);
    assert.equal(isBlockedFetchHost("::ffff:0:7f00:1"), true);
    assert.equal(isBlockedFetchHost("::ffff:0:127.0.0.1"), true);
    assert.equal(parseHttpsUrl("https://[::]/a.md"), null);
    assert.equal(parseHttpsUrl("https://[::7f00:1]/a.md"), null);
    assert.equal(parseHttpsUrl("https://[64:ff9b::7f00:1]/a.md"), null);
    assert.equal(parseHttpsUrl("https://[2002:7f00:1::]/a.md"), null);
    assert.equal(parseHttpsUrl("https://[::ffff:0:127.0.0.1]/a.md"), null);
    assert.equal(isBlockedFetchHost("2001:4860:4860::8888"), false);
    assert.equal(isBlockedFetchHost("64:ff9b::808:808"), false);
    assert.equal(isBlockedFetchHost("2002:808:808::"), false);
    assert.equal(
      parseHttpsUrl("https://[2001:4860:4860::8888]/a.md")?.hostname,
      "[2001:4860:4860::8888]",
    );
  });

  it("accepts helper messages only from a framed same-origin parent", () => {
    const parent = {};
    const view = {
      parent,
      location: { origin: "https://markdown.example" },
    };
    assert.equal(
      isTrustedUrlFetchSender(
        { source: parent, origin: "https://markdown.example" },
        view,
      ),
      true,
    );
    assert.equal(
      isTrustedUrlFetchSender(
        { source: {}, origin: "https://markdown.example" },
        view,
      ),
      false,
    );
    assert.equal(
      isTrustedUrlFetchSender(
        { source: parent, origin: "https://evil.example" },
        view,
      ),
      false,
    );
    const top = { location: { origin: "https://markdown.example" } };
    top.parent = top;
    assert.equal(
      isTrustedUrlFetchSender(
        { source: top, origin: "https://markdown.example" },
        top,
      ),
      false,
    );
  });

  it("allows Authorization only on GitHub-style API URLs", () => {
    assert.equal(
      authorizationAllowedForFetchUrl(
        "https://api.github.com/repos/a/b/contents/x.md",
      ),
      true,
    );
    assert.equal(
      authorizationAllowedForFetchUrl(
        "https://git.example.test/api/v3/repos/a/b/contents/x.md",
      ),
      true,
    );
    assert.equal(
      authorizationAllowedForFetchUrl("https://example.com/readme.md"),
      false,
    );
    assert.equal(
      authorizationAllowedForFetchUrl(
        "https://raw.githubusercontent.com/a/b/main/x.md",
      ),
      false,
    );
    assert.equal(
      authorizationAllowedForFetchUrl("https://localhost/api/v3/repos"),
      false,
    );
  });

  it("derives file names from paths", () => {
    assert.equal(
      fileNameFromUrl("https://example.com/docs/readme.md"),
      "readme.md",
    );
    assert.equal(fileNameFromUrl("https://example.com/"), "untitled.md");
  });

  it("allows soft content types", () => {
    assert.equal(
      isAllowedFetchContentType("text/markdown; charset=utf-8"),
      true,
    );
    assert.equal(isAllowedFetchContentType("application/octet-stream"), true);
    assert.equal(isAllowedFetchContentType("image/png"), false);
  });

  it("detects Slack auth-gated hosts", () => {
    assert.equal(isAuthGatedHost("files.slack.com"), true);
    assert.equal(isAuthGatedHost("app.slack.com"), true);
    assert.equal(isAuthGatedHost("example.com"), false);
  });

  it("validates message shapes", () => {
    const msg = makeUrlFetchMessage({
      action: "fetch",
      req: "1",
      url: "https://x",
    });
    assert.equal(isUrlFetchMessage(msg), true);
    assert.equal(isUrlFetchMessage({ type: "nope" }), false);
  });
});

describe("github-url", () => {
  it("parses github.com blob URLs", () => {
    const target = parseGithubFileUrl(
      "https://github.com/acme/widgets/blob/main/docs/guide.md",
    );
    assert.ok(target);
    assert.equal(target.owner, "acme");
    assert.equal(target.repo, "widgets");
    assert.equal(target.ref, "main");
    assert.equal(target.path, "docs/guide.md");
    assert.equal(target.apiBase, "https://api.github.com");
    assert.match(
      githubContentsApiUrl(target),
      /api\.github\.com\/repos\/acme\/widgets\/contents\/docs\/guide\.md\?ref=main/,
    );
    assert.equal(
      githubRawContentUrl(target),
      "https://raw.githubusercontent.com/acme/widgets/main/docs/guide.md",
    );
  });

  it("parses raw.githubusercontent.com URLs", () => {
    const target = parseGithubFileUrl(
      "https://raw.githubusercontent.com/acme/widgets/main/README.md",
    );
    assert.ok(target);
    assert.equal(target.path, "README.md");
    assert.equal(target.ref, "main");
  });

  it("parses raw.githubusercontent.com refs/heads URLs", () => {
    const target = parseGithubFileUrl(
      "https://raw.githubusercontent.com/mxstbr/markdown-test-file/refs/heads/master/TEST.md",
    );
    assert.ok(target);
    assert.equal(target.owner, "mxstbr");
    assert.equal(target.repo, "markdown-test-file");
    assert.equal(target.ref, "refs/heads/master");
    assert.equal(target.path, "TEST.md");
  });

  it("parses configured enterprise hosts", () => {
    const target = parseGithubFileUrl(
      "https://github.example.test/org/repo/blob/develop/a.md",
      ["github.example.test"],
    );
    assert.ok(target);
    assert.equal(target.apiBase, "https://github.example.test/api/v3");
    assert.equal(target.host, "github.example.test");
  });

  it("classifies open URL kinds", () => {
    assert.equal(classifyOpenUrl("not-a-url"), "invalid");
    assert.equal(
      classifyOpenUrl("https://files.slack.com/files-pri/T/F/download/x.md"),
      "auth-fallback",
    );
    assert.equal(
      classifyOpenUrl("https://github.com/a/b/blob/main/x.md"),
      "github",
    );
    assert.equal(
      classifyOpenUrl(
        "https://raw.githubusercontent.com/acme/widgets/main/README.md",
      ),
      "public",
    );
    assert.equal(classifyOpenUrl("https://example.com/x.md"), "public");
  });
});

describe("tokenAllowedFor", () => {
  it("sends the github.com token only to api.github.com", () => {
    assert.equal(
      tokenAllowedFor(
        "https://api.github.com/repos/a/b/contents/x.md",
        "github.com",
      ),
      true,
    );
    assert.equal(
      tokenAllowedFor(
        "https://github.evil.test/api/v3/repos/a/b/contents/x.md",
        "github.com",
      ),
      false,
    );
    assert.equal(
      tokenAllowedFor("https://api.github.com.evil.test/repos", "github.com"),
      false,
    );
  });

  it("sends an enterprise token only to that host's /api/v3", () => {
    const host = "git.example.test";
    assert.equal(
      tokenAllowedFor(`https://${host}/api/v3/repos/a/b/contents/x.md`, host),
      true,
    );
    assert.equal(tokenAllowedFor(`https://${host}/a/b/blob/x.md`, host), false);
    assert.equal(
      tokenAllowedFor("https://api.github.com/repos/a/b/contents/x.md", host),
      false,
    );
    assert.equal(
      tokenAllowedFor(`https://${host}.evil.test/api/v3/repos`, host),
      false,
    );
    assert.equal(
      tokenAllowedFor(`https://${host}:8443/api/v3/repos`, host),
      false,
    );
    assert.equal(tokenAllowedFor(`http://${host}/api/v3/repos`, host), false);
  });

  it("matches the API URL built for parsed targets", () => {
    const target = parseGithubFileUrl(
      "https://git.example.test/org/repo/blob/main/a.md",
      ["git.example.test"],
    );
    assert.ok(target);
    assert.equal(
      tokenAllowedFor(githubContentsApiUrl(target), target.host),
      true,
    );
    assert.equal(
      tokenAllowedFor(githubContentsApiUrl(target), "github.com"),
      false,
    );
  });

  it("never allows a token for raw.githubusercontent.com or empty hosts", () => {
    assert.equal(
      tokenAllowedFor(
        "https://raw.githubusercontent.com/a/b/main/x.md",
        "raw.githubusercontent.com",
      ),
      false,
    );
    assert.equal(tokenAllowedFor("https://api.github.com/repos", ""), false);
  });
});

describe("approved-fetch-hosts", () => {
  /** @type {Map<string, string>} */
  let store;
  /** @type {Storage | undefined} */
  let original;

  function makeMemoryStorage() {
    return {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
    };
  }

  beforeEach(() => {
    store = new Map();
    original = globalThis.localStorage;
    globalThis.localStorage = /** @type {Storage} */ (makeMemoryStorage());
  });

  afterEach(() => {
    if (original === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = original;
  });

  it("persists approved hosts and skips confirm on repeat", () => {
    assert.equal(isApprovedFetchHost("cdn.example.com"), false);
    assert.equal(
      ensureFetchHostApproved("cdn.example.com", { confirm: () => true }),
      true,
    );
    assert.equal(isApprovedFetchHost("cdn.example.com"), true);
    assert.deepEqual(readApprovedFetchHosts(), ["cdn.example.com"]);
    assert.equal(
      ensureFetchHostApproved("cdn.example.com", {
        confirm: () => {
          throw new Error("should not confirm again");
        },
      }),
      true,
    );
    addApprovedFetchHost("Other.Example.com");
    assert.deepEqual(readApprovedFetchHosts().sort(), [
      "cdn.example.com",
      "other.example.com",
    ]);
    writeApprovedFetchHosts(["a.example"]);
    assert.equal(
      localStorage.getItem(APPROVED_FETCH_HOSTS_KEY),
      '["a.example"]',
    );
  });

  it("aborts when the user declines the confirm", () => {
    assert.equal(
      ensureFetchHostApproved("evil.example", { confirm: () => false }),
      false,
    );
    assert.equal(isApprovedFetchHost("evil.example"), false);
  });
});
