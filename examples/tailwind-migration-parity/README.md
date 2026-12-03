# Migrate a Tailwind utility card

The card uses three Tailwind utilities. `baseline.css` preserves their original declarations, and `fixture.html` contains the rendered card. Kiku compiles the TSX independently and compares computed styles on the same HTML at 375 × 812.

Run `npm install`, `npx playwright-core install chromium`, and `npm run parity` in this directory. The expected report has 100% parity and zero mismatched properties. Run `npm run check` to check the source.
