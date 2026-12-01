// Every bug fixed in kiku's history that has a property test in tests/bug-regressions.test.ts.
// `fix` is the commit that fixed it; `preFix` is the tree the property must fail on (normally fix^).
// `treeNote` says why a row runs on a tree other than fix^.
export interface BugEntry {
  id: string;
  fix: string;
  preFix: string;
  export: string;
  property: string;
  treeNote?: string;
  /** Set when the property still fails on the current tree: the fix is incomplete (test.failing). */
  live?: string;
}

const R = (id: string, fix: string, preFix: string, exp: string, property: string, treeNote?: string): BugEntry => ({
  id,
  fix,
  preFix,
  export: exp,
  property,
  ...(treeNote ? { treeNote } : {}),
});

export const BUGS: BugEntry[] = [
  R("BUG-01", "7b994a0", "d0333f1", "parseCssColor", "parseCssColor never returns a non-finite channel for malformed hex digits or numbers"),
  R("BUG-02", "7b994a0", "d0333f1", "parseCssColor", "accepted rgb()/rgba()/oklch() values are clamped to [0,255], [0,1], L in [0,1], H in [0,360)"),
  R("BUG-03", "7b994a0", "d0333f1", "parseCssColor", "a negative oklch() hue parses to the same color as its positive equivalent"),
  R("BUG-04", "7b994a0", "d0333f1", "alphaComposite", "alphaComposite output stays in [0,255] and [0,1] for out-of-range alpha and channels"),
  R("BUG-05", "7b994a0", "d0333f1", "contrastRatio", "contrastRatio is within 0.01 below the WCAG ratio and above it by at most 1e-14, also for the pairs that miss 3, 4.5 and 7 by less than 1e-12"),
  R("BUG-06", "7b994a0", "d0333f1", "generateAccessiblePalette", "every light/dark pair in contrastChecks meets minNormalContrast in [4.5, 8] by exact ratio"),
  R("BUG-08", "7b994a0", "d0333f1", "runStaticCheck", "runStaticCheck without cwd does not throw and equals the run with cwd = process.cwd()"),
  R("BUG-09", "7b994a0", "d0333f1", "createKikuUi", "Object.prototype names as role or variant key behave like undefined names"),
  R("LIVE-01", "7b994a0", "d0333f1", "createKikuUi", "an Object.prototype name as a variant value behaves like an undefined value"),
  R("BUG-10", "7b994a0", "d0333f1", "sortKikuClasses", "light: and dark: tokens are adjacent, never interleaved with unknown variants"),
  R("BUG-11", "7b994a0", "d0333f1", "sortKikuClasses", "equal-rank tokens are ordered by code units, not by localeCompare"),
  R("BUG-05B", "7b994a0", "d0333f1", "KikuOracleEngine", "browser probe reports COMPUTED_CONTRAST_FAIL for text whose exact ratio is in [4.495, 4.5), on white and for #898cb8 on #3e2217 (3.5e-13 short)"),
  R("BUG-12", "d0333f1", "1a849f4", "KikuOracleEngine", "an SVG link whose focus is drawn by a child shape's stroke/stroke-width (within its first 6 shape descendants) is never FOCUS_RING_INVISIBLE"),
  R("LIVE-03", "d0333f1", "1a849f4", "KikuOracleEngine", "an SVG link whose focus ring shape follows any number of icon paths is never FOCUS_RING_INVISIBLE"),
  R("BUG-13", "d0333f1", "1a849f4", "KikuOracleEngine", "an input whose focus is drawn by its parent via :has(input:focus-visible) is never FOCUS_RING_INVISIBLE"),
  R("BUG-14", "1a849f4", "285086a", "KikuOracleEngine", "a trigger that reloads or navigates synchronously never makes verify() throw"),
  R("LIVE-04", "b95584d", "285086a", "KikuOracleEngine", "a trigger that reloads or navigates synchronously never drops another widget's finding", "the loss is intermittent on 9411325 and reproducible on this earlier tree"),
  R("LIVE-02", "b95584d", "9411325", "KikuOracleEngine", "triggers that navigate or reload, synchronously or later, never make verify() throw or drop another widget's finding"),
  R("LIVE-05", "3b373bd", "6d02e5d", "KikuOracleEngine", "after a trigger's own click navigates, the next widget is probed on a newly loaded document, for a URL with no fragment, a fragment, a query and a fragment, or a redirected path"),
  R("LIVE-06", "0623599", "3b373bd", "KikuOracleEngine", "a trigger whose click leaves the document in place (mailto:, tel:, download, 204, attachment, a type Chromium downloads, form POST, a navigation the page cancels) is inspected like any other trigger", "the tiff kind passes from 73b1ff4, which stopped counting every image/* response as replacing the document"),
  R("LIVE-07", "b95584d", "9411325", "KikuOracleEngine", "a page-started navigation that lands later (0, 30 or 150 ms on, or on the next click) leaves another widget the findings it has on the page without the navigating trigger, no more and no fewer"),
  R("NAV-01", "857cd10", "783265f", "KikuOracleEngine", "a GET form submitted by script leaves no findings on the dismissed dialog and preserves the reachable dialog's findings"),
  R("NAV-02", "857cd10", "783265f", "KikuOracleEngine", "two successive destinations assigned in one click preserve the next dialog's findings within the default budget"),
  R("NAV-03", "857cd10", "783265f", "KikuOracleEngine", "an attachment downloaded on page load preserves both reachable dialogs' findings within the default budget"),
  R("NAV-04", "48b3e6a", "b95584d", "KikuOracleEngine", "a returning page preserves findings on a dialog whose anonymous trigger label changes"),
  R("NAV-05", "b39f7e1", "c9352b2", "KikuOracleEngine", "two navigations on a busy page preserve the reachable dialog within the default two-viewport budget"),
  R("NAV-06", "f541323", "6409f8a", "KikuOracleEngine", "recovering a tablist distinguishes delayed keyboard setup from a broken ArrowRight handler"),
  R("NAV-07", "f541323", "6409f8a", "KikuOracleEngine", "recovery finds a late dialog among indistinguishable anonymous triggers"),
  R("NAV-08", "44bfd3a", "ee4abdd", "KikuOracleEngine", "shrinking anonymous groups on busy returns preserve a later dialog's findings"),
  R("NAV-09", "6c64ee2", "ee4abdd", "KikuOracleEngine", "background traffic preserves real keyboard findings when four dialogs share the budget"),
  R("NAV-10", "6031296", "da253ee", "KikuOracleEngine", "slow tab setup within the visit budget preserves healthy and broken keyboard behavior"),
  R("NAV-11", "6031296", "da253ee", "KikuOracleEngine", "a startup timer can render a reachable anonymous trigger without aria-busy"),
  R("NAV-12", "0a187d5", "a2cf588", "KikuOracleEngine", "a different observer response cannot supply findings for the actual visit"),
  R("NAV-13", "6bdfd32", "bc64303", "KikuOracleEngine", "a startup timer cannot hide an initially reachable dialog from regular probes"),
  R("NAV-14", "56a55ed", "ed04ba2", "KikuOracleEngine", "navigation replay preserves keyboard checks on the original initializing tab"),
  R("NAV-15", "6741ed7", "e8a3e96", "KikuOracleEngine", "slow navigation replay distinguishes interrupted tab setup from broken keyboard behavior"),
  R("NAV-16", "6741ed7", "e8a3e96", "KikuOracleEngine", "a late dialog after navigation is inspected or reported as incomplete"),
  R("NAV-17", "a3a854a", "4230549", "KikuOracleEngine", "startup timers that outlast observation make the report partial before their widgets exist"),
  R("NAV-18", "89d5b4d", "c2bfeee", "KikuOracleEngine", "quiet repeating timers leave discovery complete without hiding widgets rendered by a poll within the budget"),
  R("NAV-19", "89d5b4d", "c2bfeee", "KikuOracleEngine", "a discovered dialog whose trigger is blocked cannot count as a complete inspection"),
  R("NAV-20", "91774f2", "f80e198", "KikuOracleEngine", "the first widget on a recurring timer does not hide later widgets within the visit budget"),
  R("NAV-21", "cbfded2", "5dedbf4", "KikuOracleEngine", "the input reserve does not hide a second dialog rendered near the visit deadline"),
  R("NAV-22", "cbfded2", "5dedbf4", "KikuOracleEngine", "GET-chained polling neither hides a later dialog nor makes quiet background polling incomplete"),
  R("NAV-23", "5818831", "817b13d", "KikuOracleEngine", "a GET started after an already-ready await in a timer keeps a staged poll observable without making quiet polling incomplete"),
  R("NAV-24", "5818831", "817b13d", "KikuOracleEngine", "a cloned response retains the GET origin while its body is read"),
  R("BUG-15", "1a849f4", "285086a", "KikuOracleEngine", "text overflowing a box whose overflow is visible is never TEXT_OVERFLOW_CLIP"),
  R("BUG-16", "1a849f4", "285086a", "KikuOracleEngine", "clipped text inside an aria-hidden subtree is never TEXT_OVERFLOW_CLIP"),
  R("BUG-17", "1a849f4", "285086a", "KikuOracleEngine", "a nested <summary> is contrast-checked iff every outer <details> is open"),
  R("BUG-18", "1a849f4", "285086a", "importDesignTokens", "unprefixed --bg/--surface/--text/--border (and aliases) import into canvas/card/primary/default with their raw value"),
  R("BUG-19", "1a849f4", "285086a", "importDesignTokens", "--space-<n>: <px>px imports into visual.space[n]"),
  R("BUG-20", "1a849f4", "285086a", "runStaticCheck", "a class starting with gap but not gap- is never INVALID_CSS_INERT_PROP, while gap-<n> on a block still is"),
  R("BUG-21", "1a849f4", "285086a", "runStaticCheck", "layer-<name> outside contract layers and non-numeric z-<word> are never INVALID_CSS_INERT_PROP, while real ones still are"),
  R("BUG-22", "285086a", "ed98b71", "runStaticCheck", "a className with an opaque source (call, identifier, member access) never gets INVALID_CSS_INERT_PROP for layout utilities"),
  R("BUG-23", "285086a", "ed98b71", "runStaticCheck", "an element with a dynamic style={...} never gets INVALID_CSS_INERT_PROP for z-/layer-/inset utilities"),
  R("BUG-24", "285086a", "ed98b71", "runStaticCheck", "line-clamp-<n> blockifies an inline element, so sizing/margin utilities on it are never INVALID_CSS_INERT_PROP"),
  R("BUG-25", "285086a", "ed98b71", "runStaticCheck", "content-<align> on a block element is never INVALID_CSS_INERT_PROP"),
  R("BUG-26", "285086a", "ed98b71", "runStaticCheck", "text-<custom typeScale token> plus a text color is never CONFLICTING_UTILITY"),
  R("BUG-27", "285086a", "ed98b71", "parseContractBoundary", "tokens inside @theme with any inline/static/reference/default modifiers are parsed"),
  R("BUG-28", "285086a", "ed98b71", "parseContractBoundary", "--text-<name>--<sub> is never a type scale entry"),
  R("BUG-29", "285086a", "ed98b71", "parseContractBoundary", "a color var() alias resolves to its concrete value, also next to a self-referential @theme reference alias"),
  R("BUG-30", "ed98b71", "3fee5a4", "runStaticCheck", "sizing/margin utilities on an inline child of a flex/grid parent are never INVALID_CSS_INERT_PROP (blockification)"),
  R("BUG-31", "ed98b71", "3fee5a4", "runStaticCheck", "mutually exclusive classes in a ternary, template literal or cn() branch are never CONFLICTING_UTILITY"),
  R("BUG-32", "ed98b71", "3fee5a4", "runStaticCheck", "bg-size/position/repeat/clip/origin/attachment/image/blend utilities never conflict with a bg color"),
  R("BUG-33", "ed98b71", "3fee5a4", "runStaticCheck", "text-ellipsis/clip, text-5xl..9xl and text-[<length>] never conflict with a text color"),
  R("BUG-34", "ed98b71", "3fee5a4", "runStaticCheck", "rounded-<corner>-* for two different corners never conflict"),
  R("BUG-35", "ed98b71", "3fee5a4", "runStaticCheck", "a parent [&>tag]:flex|grid blockifies that child's inline children"),
  R("BUG-36", "ed98b71", "3fee5a4", "runStaticCheck", "absolute/fixed/float inline elements are blockified, so width/height on them is never INVALID_CSS_INERT_PROP"),
  R("BUG-37", "ed98b71", "3fee5a4", "runStaticCheck", "z-index/layer-* on a static flex/grid item is never INVALID_CSS_INERT_PROP"),
  R("BUG-38", "ed98b71", "3fee5a4", "runStaticCheck", "inline style={{ display | position }} is honored when judging INVALID_CSS_INERT_PROP"),
  R("BUG-39", "ed98b71", "3fee5a4", "runStaticCheck", "children of a responsive md:flex / sm:grid parent are never INVALID_CSS_INERT_PROP"),
  R("BUG-40", "ed98b71", "3fee5a4", "runStaticCheck", "the inline root element of an exported component (unknown parent display) is never INVALID_CSS_INERT_PROP"),
  R("BUG-41", "ed98b71", "3fee5a4", "transformSource", "devInstrumentation adds data-kiku-src to every intrinsic element and to no component or member-expression tag"),
  R("BUG-46", "318503b", "086b139", "runStaticCheck", "text-left/center/right/start/end and text-wrap/balance/pretty/nowrap never conflict with a text color"),
  R("BUG-42", "ed98b71", "3fee5a4", "KikuOracleEngine", "oklch() text color is reported COMPUTED_CONTRAST_FAIL iff its exact ratio on white is below 4.5"),
  R("BUG-43", "ed98b71", "3fee5a4", "KikuOracleEngine", "text clipped by -webkit-line-clamp or overflow:hidden never ELEMENT_OVERLAPs the following block"),
  R("BUG-44", "ed98b71", "3fee5a4", "KikuOracleEngine", "an in-flow <details> opened below the fold or under a fixed banner is never VIEWPORT_CLIPPING or OVERLAY_OCCLUDED"),
  R("BUG-45", "ed98b71", "3fee5a4", "KikuOracleEngine", "buttons, badges and pill links inside a card are never DEEP_CARD_NESTING"),
  R("BUG-47", "ecd7cbf", "abc0d6e", "KikuOracleEngine", "a menu whose ArrowDown moves data-highlighted is never KEYBOARD_NAV_BROKEN, whatever static aria-selected/data-active item it has"),
  R("BUG-48", "ed98b71", "3fee5a4", "kikuVitePlugin", "resolveId maps virtual:kiku.css?<any query> to the resolved virtual id"),
];

// Claims that did not hold: fixes that no generated input reproduces on the pre-fix tree, and a claimed bug that is the
// intended behavior. Evidence is in `tried`.
export interface NotReproducible {
  id: string;
  fix: string;
  preFix: string;
  claim: string;
  tried: string;
}
export const NOT_REPRODUCIBLE: NotReproducible[] = [
  {
    id: "NR-01",
    fix: "7b994a0",
    preFix: "d0333f1",
    claim: "createKiku()(\"toString\") leaks Object.prototype (INV-PROTOTYPE-POLLUTION as written)",
    tried: "role, variant key and variant value from 8 prototype names on d0333f1: createKiku returns the same string as for an undefined name; the real bug is in createKikuUi (BUG-09, LIVE-01)",
  },
  {
    id: "NR-02",
    fix: "7b994a0",
    preFix: "d0333f1",
    claim: "generateAccessiblePalette fails AAA at minNormalContrast 7.0 (INV-PALETTE-AAA-TARGETS as written)",
    tried: "300 random brands at exactly 7.0: every checked pair clears 7.0 (solver start lightness overshoots 6.5); the bug appears only above ~7.25 (BUG-06)",
  },
  {
    id: "NR-03",
    fix: "ecd7cbf",
    preFix: "abc0d6e",
    claim: ".k-select-option[data-highlighted] specificity / color in the layer-2 CSS",
    tried: "NOT ATTEMPTED: the select half has no pre-fix surface (<kiku-select> is new in ecd7cbf); the .k-menu-item[data-highlighted] half (added color:) did exist pre-fix and was not tried",
  },
  {
    id: "BUG-07",
    fix: "7b994a0",
    preFix: "d0333f1",
    claim: "contractHash should not depend on the key order of surfaces/inks/borders and their theme maps (withdrawn, the sorted hash reverted)",
    tried: "REPRODUCES BUT IS NOT A BUG: emitContractCss and generateContractDts write roles, variants, tokens and themes in contract order, so the hash has to depend on it. The sorted hash gave roles {a, b} and {b, a} one hash with different CSS and .d.ts (K3, K3d in docs/invariants/core.md). The test BUG-07 (withdrawn) now checks that a reordering which changes the output changes the hash",
  },
];
