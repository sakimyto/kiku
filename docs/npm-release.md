# npm releases

The [Release workflow](../.github/workflows/release.yml) uses npm Trusted Publishing from the GitHub-hosted `publish` job. The npm package settings for `@sakimyto/kiku` must allow `npm publish` for `sakimyto/kiku` and `release.yml`. No long-lived npm credential is needed. Only the npm job can request an OIDC identity, and it executes after every release check succeeds. The GitHub Release job has separate credentials and runs only for a stable release.

- **Stable release.** Merge the release preparation PR, then tag its commit on `main` with the exact `v<version>` from `package.json`. The workflow publishes the checked tarball with provenance to npm `latest`, then publishes the GitHub Release.
- **Beta release.** For an approved beta, use `v<next-patch>-beta.<number>` on the verified commit on `main`. For example, source `0.1.9` accepts `v0.1.10-beta.0`. Check the registry and Git tags first. Record the current `latest` and choose an unused beta number. Only the isolated package build gets the prerelease version, after source and site checks. The trusted publishing job checks the channel against the tarball version and publishes to `beta`. It cannot create a GitHub Release. Confirm `npx @sakimyto/kiku@beta --version` and compare `latest` against the recorded value. If publication is uncertain, read the registry before taking another action. Never move a published tag.
- **OIDC smoke release.** With approval to publish a public prerelease, tag a commit on `main` as `v<next-patch>-oidc.<number>`. For example, from source version `0.1.8`, use `v0.1.9-oidc.0`. CI first verifies the source and site at the committed stable version. Then it sets the prerelease version only in the build checkout, rebuilds the package, and smoke-tests the resulting tarball. The same npm job publishes the tarball with provenance, but to `oidc-smoke` instead of `latest`. It does not create a GitHub Release. A GitHub branch dispatch never publishes.
- **Readback.** Verify the exact npm version and tags with `npm view @sakimyto/kiku dist-tags --json --prefer-online`. In a clean installation of the exact version, use `npm audit signatures` to verify registry signatures and provenance. Verify that the tarball and its provenance identify the expected tag and commit.

## Verify a stable release from the registry

A successful publish job can precede public availability. Wait until the expected stable version resolves through `latest`. If npm reports that it is processing a package, check its public status before doing anything else. Do not repeat a successful publish.

Use a trusted checkout with the matching version in `package.json`, its release tag fetched from the canonical repository, and npm with support for `audit signatures --include-attestations`. The published check uses the registry even when the checkout has local build output.

```sh
npm view @sakimyto/kiku dist-tags --json --prefer-online
node scripts/consumer-smoke.mjs --published
```

The [consumer check](../scripts/consumer-smoke.mjs) installs `@latest` in a temporary project with install scripts disabled. It requires a successful npm signature audit. Before importing the package, it matches the installed SHA-512 with the verified provenance subject and checks the repository, workflow, tag and resolved Git commit. It then exercises the public imports, CLI, starter files and MCP in a Node environment without Bun. The default invocation still tests the local package. See [negative controls](../tests/published-evidence.test.mjs) and the [announcement checklist](launch-checks.md).

If npm returns an OIDC permission denial, check the **saved** permission list for the package. A valid stage-only connection allows staging and still rejects a direct publish. For an approved direct release, verify that the existing publisher lists `npm publish` after any required owner authentication and a fresh page load. Changing the tag management permission or relaxing account authentication is unnecessary for this workflow.
