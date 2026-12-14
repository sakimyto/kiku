# What to verify before announcing kiku

Start with a bug a reader can reproduce. Name the version and the scope of every result. A change on a branch can be demonstrated from that checkout. Only attribute it to a published version after running it on that version.

## Public release and distribution

| Question | Evidence to collect |
| --- | --- |
| Which build does a new user get? | Match the npm `latest` version, release tag and GitHub's latest non-prerelease. Check beta and smoke tags separately. |
| Is it the artifact that passed CI? | Compare the downloaded tarball SHA-512 with the release job artifact. Verify the GitHub starter archive against its accompanying SHA-256. |
| Who built it and from which source? | Run the [published consumer check](npm-release.md). Match the verified subject, source repository, workflow, ref and commit. |
| What runs during installation? | Install the stable package with lifecycle scripts disabled. Verify CLI and public exports before adding the optional browser peer. |
| Will the example survive packaging? | Inspect `npm pack --dry-run --json`. [Package tests](../tests/phase4-ecosystem.test.ts) check docs, license, marks, the single CSS example and exclusion of tests and fixtures. |
| What if publication is delayed? | A green release job can precede registry availability. Wait for a clean install by npm tag before sharing an install command. |

## First use and interoperability

| Question | Evidence to collect |
| --- | --- |
| Can a new user reproduce the claim? | Run [the small CSS example](css-focus.md) with the stated package versions in an empty directory. Keep both the unsuccessful and successful repair. |
| Does a plain HTML project work? | Check it without a contract, Tailwind or a framework runtime. Keep that path separate from React, Vue and other adapter examples. |
| Can a developer install only the static checker? | Run the packed [Node consumer](../scripts/consumer-smoke.mjs) without Playwright or Bun. Confirm that the optional dependency has a recovery message. |
| Which systems were exercised? | Cite the OS and Node matrix in the [specific workflow](../.github/workflows/ci.yml). Browser engine coverage is a separate test. |
| Can an agent act on the result? | Keep the key sequence, target selector, measured geometry and suggested change together. Verify the MCP handshake and tool call as well as the CLI. |
| Can CI tell failure from missing coverage? | Exercise clean, confirmed, invalid and incomplete runs. Use the [exit codes](getting-started.md) and inspect partial reasons before counting fixes. |

## CSS and keyboard behavior

| Question | Evidence to collect |
| --- | --- |
| Did a real action expose the defect? | Use Tab and Shift+Tab. Preserve the failing step, selector and viewport. Static markup alone cannot establish what happened after focus. |
| Was the whole target covered? | Include a fully opaque bar and a bar leaving one pixel visible. Test corner radius, padding, border clipping and stacking order. |
| Does paint match the hit box? | Include transparent media, ancestor opacity, masks, filters, text-only backgrounds and blend modes. Record ambiguous observations separately. |
| Which edge needs space? | Exercise top, bottom, left, right and a centered overlay. Report the visible inset in CSS pixels only for a single identifiable edge. |
| Which container moved? | Check a nested scroller with unchanged window scroll and verify its original offset is restored. |
| Did a style-only workaround pass? | A thicker focus outline remains blocked. Removing the stop must not certify a repair. Repeat the original interaction after changing the layout. |
| Do the supported engines agree? | Run [CSS focus controls](../tests/css-focus.test.ts) on Chromium, Firefox and WebKit. Include browser-specific behavior when reporting differences. |
| What else can break after opening a control? | Run [modal containment](../tests/controlled-modal.test.ts), [Escape and focus return](../tests/targeted-escape-focus.test.ts) and [motion](../tests/motion-exit-oracle.test.ts) cases. |

## Evidence, safety and community

| Question | Evidence to collect |
| --- | --- |
| What is the denominator? | Pair seeded defects with clean controls. Link `bun run bench` and the fixture counts. Separate synthetic results from independently observed product defects. |
| Is the speed claim reproducible? | Name the operation, page size and unit. Keep computed-style call counts separate from elapsed time, page load time and whole-audit speed. |
| Did the app change between visits? | Retain only complete baselines for the same scope. Check [partial delta cases](../tests/oracle-partial-delta.test.ts) including a missing route or control. |
| Can the example damage real data? | Use a local disposable app and test account. Inspect scripts and project configuration before execution. Read [the trust boundaries](../SECURITY.md). |
| Do reports leak sensitive information? | Review screenshots, DOM text, URLs and storage state locally. Share a synthetic reproduction, never a production session. |
| Are issues and disclosures routed correctly? | Point users to [maintainer-led feedback](../CONTRIBUTING.md), opt-in public reports and the [private vulnerability channel](../SECURITY.md). |
| Do page titles stay in place during navigation? | `bun run site:build` [compares all 18 localized routes](../site/page-layout.ts) at 320, 768 and 1680 CSS pixels. The main column centers at a maximum of 1408px. The title starts at the same horizontal and vertical position on every route at each width. |
| Are the site and CLI saying the same thing? | Check English and Japanese instructions, narrow screens, contrast, copy controls and generated metadata with `bun run site:build` and [site tests](../tests/r5-free-service.test.ts). |
| What can this result establish? | State the browser, viewport, reached controls, partial states and known blind spots. Keep compliance and application-wide accessibility claims out of a fixture result. |
