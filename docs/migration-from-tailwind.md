# Adopt kiku alongside Tailwind

**Zero-test live UI state oracle & design-contract checker for Tailwind CSS and AI-built interfaces.**

Keep Tailwind v4 as your utility compiler. kiku adds a source check, browser evidence and an optional design contract. Adding it does not require a Tailwind, framework or component migration.

1. Run `npx kiku check src --format json` before adding a contract. Without a contract it reports likely bugs and leaves raw z-index and required style states alone. Use `--strict-policy` to preview those rules.
2. Identify the routes and UI states you want the oracle to probe. Install `playwright-core` alongside `@sakimyto/kiku` (or run `npx -y -p @sakimyto/kiku -p playwright-core kiku verify ...`), start the app, and run `npx kiku verify http://localhost:5173 --routes /,/settings --budget 3000`. The budget is in milliseconds per route. Exit `0` means success, `1` means findings or failed routes, `2` means invalid usage or a command failure, and `3` means incomplete without a confirmed error or failed route. Read `partial` alongside the findings.
3. Add a contract with `kiku init` when you want common rules for colors, layers or styles. `check` discovers a root `kiku.contract.ts` or `kiku.contract.json`, and `--contract path` selects another file. To aggregate static and runtime evidence, use `kiku audit src --url http://localhost:5173`.
4. Pilot contract classes in one area. Compile CSS with `kiku compile src --out .kiku/kiku.css --scope .kiku-pilot`, or use the Vite integration. Keep existing utilities for layout. `kiku typegen` gives you type declarations and `kiku context` gives your team and coding agents a summary.

The supported CLI is `init`, `check`, `verify`, `audit`, `compile`, `typegen`, `context`, `mcp`, `doctor`, and `version`. The supported package entry points are `@sakimyto/kiku` (`.`), `@sakimyto/kiku/ui` (`./ui`), `@sakimyto/kiku/vite` (`./vite`), and `@sakimyto/kiku/oracle` (`./oracle`).

`kiku-native` is an experimental CSS backend for greenfield static sites. It is not a drop-in replacement for Tailwind v4 or its ecosystem. kiku does not redesign or mechanically migrate your classes, replace tests for business behavior, or certify accessibility. `check --fix` and `lift` are disabled in v0.1.0. Review reported findings and edit source explicitly.

[Full setup and command examples](getting-started.md)
