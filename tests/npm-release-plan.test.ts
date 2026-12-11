// SPDX-License-Identifier: MIT
import { expect, test } from "bun:test";
import { releasePlan } from "../scripts/release-plan.ts";

test("only the source version can publish to npm latest", () => {
  expect(releasePlan("0.1.8", "refs/tags/v0.1.8")).toEqual({ version: "0.1.8", npmTag: "latest" });
  expect(releasePlan("0.1.8", "refs/heads/main")).toEqual({ version: "0.1.8", npmTag: "" });
  expect(releasePlan("0.1.8", "refs/heads/v0.1.8")).toEqual({ version: "0.1.8", npmTag: "" });
});

test("only the immediate next patch's explicit OIDC smoke build can publish to oidc-smoke", () => {
  expect(releasePlan("0.1.8", "refs/tags/v0.1.9-oidc.0")).toEqual({
    version: "0.1.9-oidc.0", npmTag: "oidc-smoke",
  });
  expect(releasePlan("1.2.99", "refs/tags/v1.2.100-oidc.12")).toEqual({
    version: "1.2.100-oidc.12", npmTag: "oidc-smoke",
  });
});

test("rejects mismatched, malformed or unrelated tags rather than selecting a channel", () => {
  for (const tag of [
    "v0.1.9", "v0.1.7", "v0.1.8-oidc.0", "v0.1.10-oidc.0", "v0.1.9-oidc.00", "v0.1.9-oidc.-1",
    "v0.1.9-oidc.0+build", "v0.1.9-rc.0", "v0.1.8/other", "release", "v0.1.9-oidc.0\nlatest", "v0.1.9-oidc.0\n",
  ]) {
    expect(() => releasePlan("0.1.8", `refs/tags/${tag}`)).toThrow("Release tag must match");
  }
  for (const version of ["0.1.08", "0.1.8-rc.0", "0.1.8\n", "", "v0.1.8"]) {
    expect(() => releasePlan(version, "refs/heads/main")).toThrow("must have a stable version");
  }
});
