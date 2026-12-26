import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { JSDOM } from "jsdom";
import {
  isSafeMediaUri,
  isSafeSrcset,
  stripRemoteCssUrls,
  stripRemoteMediaAttributes,
} from "../../src/lib/safe-media-uri.js";

describe("safe-media-uri", () => {
  it("classifies URIs for no-phone-home policy", () => {
    assert.equal(isSafeMediaUri(""), true);
    assert.equal(isSafeMediaUri("data:image/gif;base64,R0lG"), true);
    assert.equal(isSafeMediaUri("blob:null/abc"), true);
    assert.equal(isSafeMediaUri("#frag"), true);
    assert.equal(isSafeMediaUri("?q=1"), true);
    assert.equal(
      isSafeMediaUri("https://raw.githubusercontent.com/a/b/c.png"),
      false,
    );
    assert.equal(isSafeMediaUri("HTTPS://Evil.Example/x"), false);
  });

  it("clears svg image and use hrefs", () => {
    const { window: win } = new JSDOM(`<!DOCTYPE html><div id="root"></div>`);
    const root = win.document.getElementById("root");
    root.innerHTML =
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">` +
      `<image href="https://evil.test/a.svg"></image>` +
      `<use xlink:href="https://evil.test/b.svg"></use>` +
      `</svg>`;
    const image = root.querySelector("image");
    const use = root.querySelector("use");
    assert.ok(image);
    assert.ok(use);
    stripRemoteMediaAttributes(image);
    stripRemoteMediaAttributes(use);
    assert.equal(image.getAttribute("href"), null);
    assert.equal(use.getAttribute("xlink:href"), null);
    assert.equal(
      use.getAttributeNS("http://www.w3.org/1999/xlink", "href"),
      null,
    );
  });

  it("strips remote srcset, poster, and CSS url() values", () => {
    assert.equal(isSafeSrcset("./a.png 1x, ./b.png 2x"), true);
    assert.equal(isSafeSrcset("./a.png 1x, https://evil.test/b.png 2x"), false);
    assert.equal(
      stripRemoteCssUrls("background:url(https://evil.test/x.png) center"),
      "background:none center",
    );
    assert.equal(
      stripRemoteCssUrls("background:url(./local.png)"),
      "background:url(./local.png)",
    );

    const { window: win } = new JSDOM(`<!DOCTYPE html><div id="root"></div>`);
    const root = win.document.getElementById("root");
    root.innerHTML =
      `<img alt="x" srcset="https://evil.test/a.png 1x, ./ok.png 2x">` +
      `<video poster="https://evil.test/p.jpg"></video>` +
      `<div style="background:url(https://evil.test/bg.png);color:red"></div>` +
      `<link rel="preload" as="image" imagesrcset="https://evil.test/c.png 1x">`;
    const img = root.querySelector("img");
    const video = root.querySelector("video");
    const div = root.querySelector("div");
    const link = root.querySelector("link");
    assert.ok(img && video && div && link);
    stripRemoteMediaAttributes(img);
    stripRemoteMediaAttributes(video);
    stripRemoteMediaAttributes(div);
    stripRemoteMediaAttributes(link);
    assert.equal(img.hasAttribute("srcset"), false);
    assert.equal(video.hasAttribute("poster"), false);
    assert.equal(div.getAttribute("style"), "background:none;color:red");
    assert.equal(link.hasAttribute("imagesrcset"), false);
  });
});
