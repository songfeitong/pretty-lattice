import { expect, test } from "bun:test";

const indexHtml = await Bun.file(new URL("../index.html", import.meta.url)).text();

test("keeps an HTML fallback visible until the frontend starts", () => {
  expect(indexHtml).toContain("Starting Pretty Lattice");
  expect(indexHtml).toContain("data-startup-fallback");
  expect(indexHtml).toContain("JavaScript is disabled");
});

test("turns a stalled startup into an actionable browser message", () => {
  expect(indexHtml).toContain("Pretty Lattice could not start");
  expect(indexHtml).toContain("prl --verbose");
  expect(indexHtml).toContain("setTimeout");
});

test("delays startup indicator without flashing a card box and syncs theme via html.dark", () => {
  expect(indexHtml).toContain("html.dark");
  expect(indexHtml).not.toContain("@media (prefers-color-scheme: dark)");
  expect(indexHtml).toContain("startup-fade-in");
  expect(indexHtml).toContain('data-startup-state="loading"');
  expect(indexHtml).toContain('data-startup-state="error"');
  expect(indexHtml).toContain("280");
});
