import { afterAll, expect, test } from "bun:test";
import { compareCssParity } from "../src/parity.ts";

let visits = 0;
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(req) {
  const { pathname } = new URL(req.url);
  if (pathname === "/docs") return Response.redirect(new URL("/docs/", req.url));
  if (pathname === "/unstable") return Response.redirect(new URL(++visits % 2 ? "/first" : "/second", req.url));
  const body = /^\/\d+$/.test(pathname)
    ? `<script>setTimeout(() => location.replace("/end"), ${Number(pathname.slice(1))})</script>`
    : '<main id="landing">Page</main>';
  return new Response(body, { headers: { "content-type": "text/html" } });
} });
afterAll(() => server.stop(true));
const url = (path: string) => new URL(path, server.url).href;
const compare = (path: string, allowRedirects = false) => compareCssParity({
  url: url(path), allowRedirects, viewports: ["800x600"], properties: ["color"],
  baselineCss: "", candidateCss: "#landing{color:red}",
});
for (const delay of [400, 800]) test(`CSS snapshot follows delayed redirect at ${delay}ms`, async () => {
  expect(await compare('/' + delay).catch(e => e.message)).toBe(`CSS parity route redirected from ${url('/' + delay)} to ${url('/end')}`);
  expect((await compare('/' + delay, true)).diffs.some(d => d.selector === "#landing")).toBe(true);
}, 15000);
test("unstable baseline and candidate", async () => {
  expect(await compare("/unstable", true).catch(e => e.message)).toBe(`CSS parity route is unstable (baseline at ${url("/first")}, candidate at ${url("/second")})`);
}, 15000);
test("canonical slash in parity", async () => {
  expect((await compare("/docs")).elementsChecked).toBeGreaterThan(0);
}, 10000);
