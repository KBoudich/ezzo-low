import { describe, expect, test } from "bun:test";
import { isApartFromDesigner } from "../src/webcontainer";

const designer = "http://localhost:5199/#/stack/x";

describe("a preview without a sandbox must be on another site", () => {
  test("WebContainer's own host is apart from the designer", () => {
    expect(
      isApartFromDesigner("https://abc--4321--1.local-corp.webcontainer-api.io", designer),
    ).toBe(true);
  });

  test("the designer's own host is not, on any port or scheme", () => {
    expect(isApartFromDesigner("http://localhost:5199/", designer)).toBe(false);
    // Another port on the same host shares cookies with the designer.
    expect(isApartFromDesigner("http://localhost:4321/", designer)).toBe(false);
    expect(isApartFromDesigner("https://localhost/", designer)).toBe(false);
  });

  test("the loopback server counts as the designer's neighbour, not an outsider, when the designer is on 127.0.0.1", () => {
    expect(isApartFromDesigner("http://127.0.0.1:4321/", "http://127.0.0.1:5199/")).toBe(false);
  });

  test("addresses that are not web pages, or cannot be read, are refused", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,x",
      "blob:http://localhost:5199/a",
      "file:///etc/passwd",
      "",
      "not a url",
    ])
      expect(isApartFromDesigner(bad, designer)).toBe(false);
    expect(isApartFromDesigner("https://example.org/", "not a url")).toBe(false);
  });
});
