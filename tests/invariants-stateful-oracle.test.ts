// TanStack Oracles-inspired Stateful ARIA Model-Based Testing & Automated Shrinking
// Runs randomized multi-step interaction histories against Kiku's real browser custom elements
// (<kiku-tabs>, <kiku-menu>, <kiku-accordion>, <kiku-switch>) and compares every step against
// an independent pure reference state machine. Any divergence is shrunk via delta-debugging
// to a 1-minimal legal witness.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { KIKU_ELEMENTS_RUNTIME_SCRIPT } from "../src/elements.ts";
import { KikuOracleEngine } from "../src/oracle.ts";

class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 0x100000000;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)]!;
  }
}

/**
 * Delta-debugging history shrinker (TanStack Oracles witness minimization):
 * Given a failing action sequence, iteratively removes chunks and single actions
 * until no single action can be removed without the failure disappearing (1-minimal witness).
 */
export async function shrinkHistory<Action>(
  history: readonly Action[],
  fails: (candidate: readonly Action[]) => Promise<boolean> | boolean
): Promise<Action[]> {
  let current = [...history];
  if (current.length <= 1) return current;

  // Coarse binary chunk pruning
  let chunkSize = Math.floor(current.length / 2);
  while (chunkSize >= 1) {
    let shrunk = false;
    for (let start = 0; start < current.length; start += chunkSize) {
      const candidate = [...current.slice(0, start), ...current.slice(start + chunkSize)];
      if (candidate.length === 0) continue;
      if (await fails(candidate)) {
        current = candidate;
        shrunk = true;
        break;
      }
    }
    if (!shrunk) {
      chunkSize = Math.floor(chunkSize / 2);
    }
  }

  // Final single-step 1-minimality pass
  let improved = true;
  while (improved && current.length > 1) {
    improved = false;
    for (let i = 0; i < current.length; i++) {
      const candidate = [...current.slice(0, i), ...current.slice(i + 1)];
      if (await fails(candidate)) {
        current = candidate;
        improved = true;
        break;
      }
    }
  }
  return current;
}

describe("Stateful ARIA Model-Based Oracles & Automated Witness Shrinking", () => {
  let engine: KikuOracleEngine;
  let browser: Browser;
  let ctx: BrowserContext;
  let page: Page;

  beforeAll(async () => {
    engine = new KikuOracleEngine();
    browser = await engine.ensureBrowser();
    ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
    page = await ctx.newPage();
    await page.setContent(`<!doctype html><html lang="en"><body><div id="stage"></div></body></html>`);
    await page.addScriptTag({ content: KIKU_ELEMENTS_RUNTIME_SCRIPT });
  }, 30_000);

  afterAll(async () => {
    await ctx?.close();
    await engine?.close();
  });

  test("shrinkHistory reduces a 25-step failing trace with a stateful mutant to a <=3-step 1-minimal witness", async () => {
    type Op = { kind: "open" } | { kind: "close" } | { kind: "next" } | { kind: "prev" } | { kind: "noop" };
    // Mutant law: fails iff an "open" is followed later by two "next" calls without a "close" in between.
    const mutantFails = (ops: readonly Op[]): boolean => {
      let open = false;
      let nextCount = 0;
      for (const op of ops) {
        if (op.kind === "open") {
          open = true;
          nextCount = 0;
        } else if (op.kind === "close") {
          open = false;
          nextCount = 0;
        } else if (op.kind === "next" && open) {
          nextCount++;
          if (nextCount >= 2) return true;
        }
      }
      return false;
    };

    const noisyTrace: Op[] = [
      { kind: "noop" }, { kind: "prev" }, { kind: "close" }, { kind: "noop" },
      { kind: "open" }, { kind: "noop" }, { kind: "prev" }, { kind: "next" },
      { kind: "noop" }, { kind: "prev" }, { kind: "noop" }, { kind: "next" },
      { kind: "noop" }, { kind: "close" }, { kind: "noop" }, { kind: "prev" },
      { kind: "open" }, { kind: "close" }, { kind: "noop" }, { kind: "prev" },
      { kind: "noop" }, { kind: "noop" }, { kind: "prev" }, { kind: "close" },
      { kind: "noop" },
    ];
    expect(mutantFails(noisyTrace)).toBe(true);

    const witness = await shrinkHistory(noisyTrace, mutantFails);
    expect(witness).toEqual([{ kind: "open" }, { kind: "next" }, { kind: "next" }]);
    // Verify strict 1-minimality: removing any single op makes the failure vanish.
    for (let i = 0; i < witness.length; i++) {
      expect(mutantFails([...witness.slice(0, i), ...witness.slice(i + 1)])).toBe(false);
    }
  });

  test("STATEFUL-TABS: 30 randomized 20-step histories match independent reference model across clicks, keyboard nav, RTL, and reconnect", async () => {
    type TabOp =
      | { kind: "click"; index: number }
      | { kind: "key"; key: "ArrowRight" | "ArrowLeft" | "Home" | "End" }
      | { kind: "dir"; dir: "ltr" | "rtl" }
      | { kind: "reconnect" };

    const tabCount = 4;
    const stepModel = (state: { active: number; dir: "ltr" | "rtl" }, op: TabOp) => {
      if (op.kind === "click") return { ...state, active: op.index };
      if (op.kind === "dir") return { ...state, dir: op.dir };
      if (op.kind === "reconnect") return state;
      const rtl = state.dir === "rtl";
      if (op.key === "Home") return { ...state, active: 0 };
      if (op.key === "End") return { ...state, active: tabCount - 1 };
      if (op.key === (rtl ? "ArrowLeft" : "ArrowRight")) {
        return { ...state, active: (state.active + 1) % tabCount };
      }
      return { ...state, active: (state.active - 1 + tabCount) % tabCount };
    };

    const runTabsHistory = async (ops: readonly TabOp[]): Promise<string | null> => {
      return page.evaluate(({ ops, tabCount }) => {
        const stage = document.getElementById("stage")!;
        stage.innerHTML = `<kiku-tabs id="t">
          <div data-slot="list">
            ${Array.from({ length: tabCount }, (_, i) => `<button data-slot="tab" id="tab-${i}">Tab ${i}</button>`).join("")}
          </div>
          ${Array.from({ length: tabCount }, (_, i) => `<div data-slot="panel" id="panel-${i}">Panel ${i}</div>`).join("")}
        </kiku-tabs>`;
        const el = document.getElementById("t")!;
        let active = 0;
        let dir: "ltr" | "rtl" = "ltr";

        const check = (step: number): string | null => {
          const tabs = Array.from(el.querySelectorAll('[role="tab"]')) as HTMLElement[];
          const panels = Array.from(el.querySelectorAll('[role="tabpanel"]')) as HTMLElement[];
          if (tabs.length !== tabCount || panels.length !== tabCount) return `step ${step}: wrong counts`;
          for (let i = 0; i < tabCount; i++) {
            const expected = i === active;
            if (tabs[i]!.getAttribute("aria-selected") !== String(expected)) {
              return `step ${step}: tab ${i} aria-selected=${tabs[i]!.getAttribute("aria-selected")} expected=${expected}`;
            }
            if (tabs[i]!.getAttribute("tabindex") !== (expected ? "0" : "-1")) {
              return `step ${step}: tab ${i} tabindex=${tabs[i]!.getAttribute("tabindex")}`;
            }
            if (panels[i]!.hasAttribute("hidden") !== !expected) {
              return `step ${step}: panel ${i} hidden=${panels[i]!.hasAttribute("hidden")} expected=${!expected}`;
            }
          }
          return null;
        };

        const initErr = check(-1);
        if (initErr) return initErr;

        for (let s = 0; s < ops.length; s++) {
          const op = ops[s]!;
          const tabs = Array.from(el.querySelectorAll('[role="tab"]')) as HTMLElement[];
          if (op.kind === "click") {
            tabs[op.index]!.click();
            active = op.index;
          } else if (op.kind === "dir") {
            el.style.direction = op.dir;
            dir = op.dir;
          } else if (op.kind === "reconnect") {
            stage.removeChild(el);
            stage.appendChild(el);
          } else {
            tabs[active]!.focus();
            tabs[active]!.dispatchEvent(new KeyboardEvent("keydown", { key: op.key, bubbles: true, cancelable: true }));
            const rtl = dir === "rtl";
            if (op.key === "Home") active = 0;
            else if (op.key === "End") active = tabCount - 1;
            else if (op.key === (rtl ? "ArrowLeft" : "ArrowRight")) active = (active + 1) % tabCount;
            else active = (active - 1 + tabCount) % tabCount;
          }
          const err = check(s);
          if (err) return err;
        }
        return null;
      }, { ops, tabCount });
    };

    const rng = new Rng(0x7a851001);
    const keys = ["ArrowRight", "ArrowLeft", "Home", "End"] as const;
    for (let run = 0; run < 30; run++) {
      const history: TabOp[] = [];
      let model = { active: 0, dir: "ltr" as "ltr" | "rtl" };
      for (let step = 0; step < 20; step++) {
        const roll = rng.int(0, 9);
        const op: TabOp =
          roll < 3 ? { kind: "click", index: rng.int(0, tabCount - 1) }
          : roll < 7 ? { kind: "key", key: rng.pick(keys) }
          : roll < 9 ? { kind: "dir", dir: rng.pick(["ltr", "rtl"] as const) }
          : { kind: "reconnect" };
        history.push(op);
        model = stepModel(model, op);
      }
      const err = await runTabsHistory(history);
      if (err !== null) {
        const witness = await shrinkHistory(history, async (cand) => (await runTabsHistory(cand)) !== null);
        throw new Error(`STATEFUL-TABS diverged (${err}); minimal witness (${witness.length} ops): ${JSON.stringify(witness)}`);
      }
      expect(model.active).toBeGreaterThanOrEqual(0);
    }
  });

  test("STATEFUL-MENU: 30 randomized 20-step histories match independent reference model across open/close, keyboard nav, Escape, outside click, and reconnect", async () => {
    type MenuOp =
      | { kind: "triggerClick" }
      | { kind: "key"; key: "ArrowDown" | "ArrowUp" | "Home" | "End" | "Escape" }
      | { kind: "outsideClick" }
      | { kind: "reconnect" };

    const itemCount = 3; // 4 DOM items with 1 disabled => 3 enabled items
    const runMenuHistory = async (ops: readonly MenuOp[]): Promise<string | null> => {
      return page.evaluate(({ ops, itemCount }) => {
        const stage = document.getElementById("stage")!;
        stage.innerHTML = `<button id="outside">Outside</button>
          <kiku-menu id="m">
            <button data-slot="trigger" id="m-trig">Actions</button>
            <div data-slot="panel" id="m-panel">
              <button data-slot="item">Edit</button>
              <button data-slot="item" disabled>Locked</button>
              <button data-slot="item">Duplicate</button>
              <button data-slot="item">Archive</button>
            </div>
          </kiku-menu>`;
        const el = document.getElementById("m")!;
        const trig = document.getElementById("m-trig")!;
        const panel = document.getElementById("m-panel")!;
        const outside = document.getElementById("outside")!;
        const enabledItems = () => Array.from(panel.querySelectorAll('[role="menuitem"]:not([disabled])')) as HTMLElement[];

        let open = false;
        let idx = 0;

        const check = (step: number): string | null => {
          if (panel.hasAttribute("data-open") !== open) {
            return `step ${step}: data-open=${panel.hasAttribute("data-open")} expected=${open}`;
          }
          if (trig.getAttribute("aria-expanded") !== String(open)) {
            return `step ${step}: aria-expanded=${trig.getAttribute("aria-expanded")} expected=${open}`;
          }
          const items = enabledItems();
          if (items.length !== itemCount) return `step ${step}: enabled items=${items.length}`;
          for (let i = 0; i < items.length; i++) {
            const wantHi = open && i === idx;
            if (items[i]!.hasAttribute("data-highlighted") !== wantHi) {
              return `step ${step}: item ${i} highlighted=${items[i]!.hasAttribute("data-highlighted")} expected=${wantHi}`;
            }
          }
          return null;
        };

        const initErr = check(-1);
        if (initErr) return initErr;

        for (let s = 0; s < ops.length; s++) {
          const op = ops[s]!;
          if (op.kind === "triggerClick") {
            trig.click();
            open = !open;
            if (open) idx = 0;
          } else if (op.kind === "outsideClick") {
            outside.click();
            if (open) open = false;
          } else if (op.kind === "reconnect") {
            stage.removeChild(el);
            stage.appendChild(el);
          } else if (open) {
            panel.dispatchEvent(new KeyboardEvent("keydown", { key: op.key, bubbles: true, cancelable: true }));
            if (op.key === "Escape") {
              open = false;
              if (document.activeElement !== trig) {
                return `step ${s}: Escape did not restore focus to trigger`;
              }
            } else if (op.key === "ArrowDown") {
              idx = (idx + 1) % itemCount;
            } else if (op.key === "ArrowUp") {
              idx = (idx - 1 + itemCount) % itemCount;
            } else if (op.key === "Home") {
              idx = 0;
            } else if (op.key === "End") {
              idx = itemCount - 1;
            }
          }
          const err = check(s);
          if (err) return err;
        }
        return null;
      }, { ops, itemCount });
    };

    const rng = new Rng(0x3e10cafe);
    const keys = ["ArrowDown", "ArrowUp", "Home", "End", "Escape"] as const;
    for (let run = 0; run < 30; run++) {
      const history: MenuOp[] = [];
      for (let step = 0; step < 20; step++) {
        const roll = rng.int(0, 9);
        history.push(
          roll < 3 ? { kind: "triggerClick" }
          : roll < 8 ? { kind: "key", key: rng.pick(keys) }
          : roll === 8 ? { kind: "outsideClick" }
          : { kind: "reconnect" }
        );
      }
      const err = await runMenuHistory(history);
      if (err !== null) {
        const witness = await shrinkHistory(history, async (cand) => (await runMenuHistory(cand)) !== null);
        throw new Error(`STATEFUL-MENU diverged (${err}); minimal witness (${witness.length} ops): ${JSON.stringify(witness)}`);
      }
    }
  });

  test("STATEFUL-ACCORDION & SWITCH: 30 randomized 20-step histories match independent reference models including reconnect", async () => {
    type AccOp = { kind: "toggle"; index: number } | { kind: "reconnect" };
    type SwOp = { kind: "click" } | { kind: "key"; key: " " | "Enter" } | { kind: "reconnect" };

    const runAccAndSwitch = async (accOps: readonly AccOp[], swOps: readonly SwOp[]): Promise<string | null> => {
      return page.evaluate(({ accOps, swOps }) => {
        const stage = document.getElementById("stage")!;
        stage.innerHTML = `<kiku-accordion id="acc" open-index="1">
            <div><button data-slot="trigger">A</button><div data-slot="panel">PA</div></div>
            <div><button data-slot="trigger">B</button><div data-slot="panel">PB</div></div>
            <div><button data-slot="trigger">C</button><div data-slot="panel">PC</div></div>
          </kiku-accordion>
          <kiku-switch id="sw">Notifications</kiku-switch>
          <kiku-switch id="sw-custom"><span data-slot="control" aria-label="Custom switch"></span></kiku-switch>`;

        const acc = document.getElementById("acc")!;
        const sw = document.getElementById("sw")!;
        const swCustom = document.getElementById("sw-custom")!;
        const openState = [false, true, false];

        const checkAcc = (step: number): string | null => {
          const trigs = Array.from(acc.querySelectorAll('[data-slot="trigger"]')) as HTMLElement[];
          const panels = Array.from(acc.querySelectorAll('[data-slot="panel"]')) as HTMLElement[];
          for (let i = 0; i < 3; i++) {
            if (trigs[i]!.getAttribute("aria-expanded") !== String(openState[i])) {
              return `acc step ${step}: trig ${i} aria-expanded=${trigs[i]!.getAttribute("aria-expanded")} expected=${openState[i]}`;
            }
            if (panels[i]!.hasAttribute("hidden") !== !openState[i]) {
              return `acc step ${step}: panel ${i} hidden=${panels[i]!.hasAttribute("hidden")} expected=${!openState[i]}`;
            }
          }
          return null;
        };

        let err = checkAcc(-1);
        if (err) return err;
        for (let s = 0; s < accOps.length; s++) {
          const op = accOps[s]!;
          if (op.kind === "toggle") {
            (acc.querySelectorAll('[data-slot="trigger"]')[op.index] as HTMLElement).click();
            openState[op.index] = !openState[op.index];
          } else {
            stage.removeChild(acc);
            stage.appendChild(acc);
          }
          err = checkAcc(s);
          if (err) return err;
        }

        let checked = false;
        let customChecked = false;
        const checkSw = (step: number): string | null => {
          const controls = sw.querySelectorAll('[role="switch"]');
          if (controls.length !== 1) return `sw step ${step}: expected 1 [role="switch"], found ${controls.length}`;
          const ctrl = controls[0] as HTMLElement;
          if (ctrl.getAttribute("aria-checked") !== String(checked)) {
            return `sw step ${step}: aria-checked=${ctrl.getAttribute("aria-checked")} expected=${checked}`;
          }
          const cCtrl = swCustom.querySelector('[role="switch"]') as HTMLElement | null;
          if (!cCtrl || cCtrl.getAttribute("aria-checked") !== String(customChecked)) {
            return `swCustom step ${step}: aria-checked=${cCtrl?.getAttribute("aria-checked")} expected=${customChecked}`;
          }
          return null;
        };
        err = checkSw(-1);
        if (err) return err;
        for (let s = 0; s < swOps.length; s++) {
          const op = swOps[s]!;
          const ctrl = sw.querySelector('[role="switch"]') as HTMLElement;
          const cCtrl = swCustom.querySelector('[role="switch"]') as HTMLElement;
          if (op.kind === "click") {
            ctrl.click();
            checked = !checked;
            cCtrl.click();
            customChecked = !customChecked;
          } else if (op.kind === "key") {
            cCtrl.dispatchEvent(new KeyboardEvent("keydown", { key: op.key, bubbles: true, cancelable: true }));
            customChecked = !customChecked;
          } else {
            stage.removeChild(sw);
            stage.appendChild(sw);
            stage.removeChild(swCustom);
            stage.appendChild(swCustom);
          }
          err = checkSw(s);
          if (err) return err;
        }
        return null;
      }, { accOps, swOps });
    };

    const rng = new Rng(0xacc5017c);
    for (let run = 0; run < 30; run++) {
      const accOps: AccOp[] = Array.from({ length: 20 }, () =>
        rng.int(0, 5) === 0 ? { kind: "reconnect" } : { kind: "toggle", index: rng.int(0, 2) }
      );
      const swOps: SwOp[] = Array.from({ length: 20 }, () => {
        const r = rng.int(0, 5);
        if (r === 0) return { kind: "reconnect" };
        if (r < 3) return { kind: "click" };
        return { kind: "key", key: rng.pick([" ", "Enter"] as const) };
      });
      const err = await runAccAndSwitch(accOps, swOps);
      if (err !== null) {
        const accW = await shrinkHistory(accOps, async (c) => (await runAccAndSwitch(c, swOps)) !== null);
        const swW = await shrinkHistory(swOps, async (c) => (await runAccAndSwitch(accW, c)) !== null);
        throw new Error(`STATEFUL-ACC/SW diverged (${err}); minimal witness: acc=${JSON.stringify(accW)} sw=${JSON.stringify(swW)}`);
      }
    }
  });

  test("STATEFUL-ACCORDION-SSR: initial mount honors open-index even when SSR emits aria-expanded='false', while reconnect preserves user-closed state", async () => {
    const result = await page.evaluate(() => {
      const stage = document.getElementById("stage")!;
      stage.innerHTML = `<kiku-accordion id="acc-ssr" open-index="1">
        <div><button data-slot="trigger" aria-expanded="false">A</button><div data-slot="panel" hidden>PA</div></div>
        <div><button data-slot="trigger" aria-expanded="false">B</button><div data-slot="panel" hidden>PB</div></div>
      </kiku-accordion>`;
      const acc = document.getElementById("acc-ssr")!;
      const trigs = Array.from(acc.querySelectorAll('[data-slot="trigger"]')) as HTMLElement[];
      const afterInitial = trigs.map((t) => t.getAttribute("aria-expanded"));
      trigs[1]!.click(); // user closes item 1
      stage.removeChild(acc);
      stage.appendChild(acc);
      const afterReconnect = trigs.map((t) => t.getAttribute("aria-expanded"));
      return { afterInitial, afterReconnect };
    });
    expect(result.afterInitial).toEqual(["false", "true"]);
    expect(result.afterReconnect).toEqual(["false", "false"]);
  });

  test("STATEFUL-DIALOG & DRAWER: 30 randomized 20-step histories verify open/close, Escape, backdrop, close-button, focus restoration, and reconnect", async () => {
    type DlgOp =
      | { kind: "open" }
      | { kind: "closeBtn" }
      | { kind: "backdrop" }
      | { kind: "escape" }
      | { kind: "reconnect" };

    const runModalHistory = async (tag: "kiku-dialog" | "kiku-drawer", ops: readonly DlgOp[]): Promise<string | null> => {
      return page.evaluate(({ tag, ops }) => {
        const stage = document.getElementById("stage")!;
        stage.innerHTML = `<${tag} id="mdl">
          <button data-slot="trigger" id="mdl-trig">Open</button>
          <div data-slot="backdrop" id="mdl-bd"></div>
          <div data-slot="panel" id="mdl-pn">
            <h2 data-slot="title">Title</h2>
            <button id="mdl-inner">Action</button>
            <button data-slot="close" id="mdl-close">Close</button>
          </div>
        </${tag}>`;
        const el = document.getElementById("mdl")!;
        const trig = document.getElementById("mdl-trig")!;
        const bd = document.getElementById("mdl-bd")!;
        const pn = document.getElementById("mdl-pn")!;
        const cl = document.getElementById("mdl-close")!;
        let open = false;

        const check = (step: number): string | null => {
          if (pn.hasAttribute("data-open") !== open) return `${tag} step ${step}: panel data-open=${pn.hasAttribute("data-open")} expected=${open}`;
          if (bd.hasAttribute("data-open") !== open) return `${tag} step ${step}: backdrop data-open=${bd.hasAttribute("data-open")} expected=${open}`;
          if (trig.getAttribute("aria-expanded") !== String(open)) return `${tag} step ${step}: aria-expanded=${trig.getAttribute("aria-expanded")} expected=${open}`;
          return null;
        };
        let err = check(-1);
        if (err) return err;

        for (let s = 0; s < ops.length; s++) {
          const op = ops[s]!;
          if (op.kind === "open") {
            trig.click();
            open = true;
            if (!pn.contains(document.activeElement)) return `${tag} step ${s}: focus did not move inside panel on open`;
          } else if (op.kind === "closeBtn" && open) {
            cl.click();
            open = false;
            if (document.activeElement !== trig) return `${tag} step ${s}: close button did not restore focus to trigger`;
          } else if (op.kind === "backdrop" && open) {
            bd.click();
            open = false;
            if (document.activeElement !== trig) return `${tag} step ${s}: backdrop click did not restore focus to trigger`;
          } else if (op.kind === "escape" && open) {
            pn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            open = false;
            if (document.activeElement !== trig) return `${tag} step ${s}: Escape did not restore focus to trigger`;
          } else if (op.kind === "reconnect") {
            stage.removeChild(el);
            stage.appendChild(el);
          }
          err = check(s);
          if (err) return err;
        }
        return null;
      }, { tag, ops });
    };

    const rng = new Rng(0xd1a10901);
    const kinds: DlgOp["kind"][] = ["open", "closeBtn", "backdrop", "escape", "reconnect"];
    for (const tag of ["kiku-dialog", "kiku-drawer"] as const) {
      for (let run = 0; run < 30; run++) {
        const history: DlgOp[] = Array.from({ length: 20 }, () => ({ kind: rng.pick(kinds) }));
        const err = await runModalHistory(tag, history);
        if (err !== null) {
          const witness = await shrinkHistory(history, async (c) => (await runModalHistory(tag, c)) !== null);
          throw new Error(`STATEFUL-${tag} diverged (${err}); minimal witness (${witness.length} ops): ${JSON.stringify(witness)}`);
        }
      }
    }
  });

  test("STATEFUL-POPOVER & SELECT: 30 randomized 20-step histories verify open/close, keyboard selection, value sync, outside click, and reconnect", async () => {
    type PopOp = { kind: "toggle" } | { kind: "escape" } | { kind: "outside" } | { kind: "reconnect" };
    type SelOp =
      | { kind: "toggle" }
      | { kind: "key"; key: "ArrowDown" | "ArrowUp" | "Home" | "End" | "Enter" | "Escape" }
      | { kind: "clickOpt"; index: number }
      | { kind: "outside" }
      | { kind: "reconnect" };

    const runPopAndSel = async (popOps: readonly PopOp[], selOps: readonly SelOp[]): Promise<string | null> => {
      return page.evaluate(({ popOps, selOps }) => {
        const stage = document.getElementById("stage")!;
        stage.innerHTML = `<button id="out2">Outside</button>
          <kiku-popover id="pop">
            <button data-slot="trigger" id="pop-tr">Info</button>
            <div data-slot="positioner" id="pop-pos"><div data-slot="panel" id="pop-pn">Details</div></div>
          </kiku-popover>
          <kiku-select id="sel" value="b">
            <button data-slot="trigger" id="sel-tr"><span data-slot="value">Choose</span></button>
            <div data-slot="panel" id="sel-pn">
              <button data-slot="item" data-value="a">Alpha</button>
              <button data-slot="item" data-value="b">Beta</button>
              <button data-slot="item" data-value="c">Gamma</button>
            </div>
          </kiku-select>`;

        const out = document.getElementById("out2")!;
        const pop = document.getElementById("pop")!;
        const popTr = document.getElementById("pop-tr")!;
        const popPn = document.getElementById("pop-pn")!;
        let popOpen = false;

        for (let s = 0; s < popOps.length; s++) {
          const op = popOps[s]!;
          if (op.kind === "toggle") {
            popTr.click();
            popOpen = !popOpen;
          } else if (op.kind === "escape" && popOpen) {
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            popOpen = false;
            if (document.activeElement !== popTr) return `pop step ${s}: Escape did not restore focus`;
          } else if (op.kind === "outside" && popOpen) {
            out.click();
            popOpen = false;
          } else if (op.kind === "reconnect") {
            stage.removeChild(pop);
            stage.appendChild(pop);
          }
          if (popPn.hasAttribute("data-open") !== popOpen) return `pop step ${s}: data-open=${popPn.hasAttribute("data-open")} expected=${popOpen}`;
          if (popTr.getAttribute("aria-expanded") !== String(popOpen)) return `pop step ${s}: aria-expanded=${popTr.getAttribute("aria-expanded")} expected=${popOpen}`;
        }

        const sel = document.getElementById("sel")!;
        const selTr = document.getElementById("sel-tr")!;
        const selPn = document.getElementById("sel-pn")!;
        const opts = Array.from(selPn.querySelectorAll('[role="option"]')) as HTMLElement[];
        const vals = ["a", "b", "c"];
        const labels = ["Alpha", "Beta", "Gamma"];
        let selOpen = false;
        let selectedIdx = 1; // initial value="b"
        let hiIdx = 1;

        const checkSel = (step: number): string | null => {
          if (selPn.hasAttribute("data-open") !== selOpen) return `sel step ${step}: data-open=${selPn.hasAttribute("data-open")} expected=${selOpen}`;
          if (selTr.getAttribute("aria-expanded") !== String(selOpen)) return `sel step ${step}: aria-expanded=${selTr.getAttribute("aria-expanded")} expected=${selOpen}`;
          if (sel.getAttribute("data-value") !== vals[selectedIdx]) return `sel step ${step}: data-value=${sel.getAttribute("data-value")} expected=${vals[selectedIdx]}`;
          const valSpan = selTr.querySelector('[data-slot="value"]')!;
          if (valSpan.textContent !== labels[selectedIdx]) return `sel step ${step}: label=${valSpan.textContent} expected=${labels[selectedIdx]}`;
          for (let i = 0; i < 3; i++) {
            if (opts[i]!.getAttribute("aria-selected") !== String(i === selectedIdx)) {
              return `sel step ${step}: opt ${i} aria-selected=${opts[i]!.getAttribute("aria-selected")} expected=${i === selectedIdx}`;
            }
          }
          return null;
        };
        let err = checkSel(-1);
        if (err) return err;

        for (let s = 0; s < selOps.length; s++) {
          const op = selOps[s]!;
          if (op.kind === "toggle") {
            selTr.click();
            selOpen = !selOpen;
            if (selOpen) hiIdx = selectedIdx;
          } else if (op.kind === "outside" && selOpen) {
            out.click();
            selOpen = false;
          } else if (op.kind === "clickOpt" && selOpen) {
            opts[op.index]!.click();
            selectedIdx = op.index;
            hiIdx = op.index;
            selOpen = false;
          } else if (op.kind === "key" && selOpen) {
            selPn.dispatchEvent(new KeyboardEvent("keydown", { key: op.key, bubbles: true, cancelable: true }));
            if (op.key === "Escape") selOpen = false;
            else if (op.key === "ArrowDown") hiIdx = (hiIdx + 1) % 3;
            else if (op.key === "ArrowUp") hiIdx = (hiIdx + 2) % 3;
            else if (op.key === "Home") hiIdx = 0;
            else if (op.key === "End") hiIdx = 2;
            else if (op.key === "Enter") { selectedIdx = hiIdx; selOpen = false; }
          } else if (op.kind === "reconnect") {
            stage.removeChild(sel);
            stage.appendChild(sel);
          }
          err = checkSel(s);
          if (err) return err;
        }
        return null;
      }, { popOps, selOps });
    };

    const rng = new Rng(0x5e1ec702);
    const popKinds: PopOp["kind"][] = ["toggle", "escape", "outside", "reconnect"];
    const selKeys = ["ArrowDown", "ArrowUp", "Home", "End", "Enter", "Escape"] as const;
    for (let run = 0; run < 30; run++) {
      const popOps: PopOp[] = Array.from({ length: 20 }, () => ({ kind: rng.pick(popKinds) }));
      const selOps: SelOp[] = Array.from({ length: 20 }, () => {
        const r = rng.int(0, 9);
        if (r < 3) return { kind: "toggle" };
        if (r < 7) return { kind: "key", key: rng.pick(selKeys) };
        if (r === 7) return { kind: "clickOpt", index: rng.int(0, 2) };
        if (r === 8) return { kind: "outside" };
        return { kind: "reconnect" };
      });
      const err = await runPopAndSel(popOps, selOps);
      if (err !== null) {
        const popW = await shrinkHistory(popOps, async (c) => (await runPopAndSel(c, selOps)) !== null);
        const selW = await shrinkHistory(selOps, async (c) => (await runPopAndSel(popW, c)) !== null);
        throw new Error(`STATEFUL-POP/SEL diverged (${err}); minimal witness: pop=${JSON.stringify(popW)} sel=${JSON.stringify(selW)}`);
      }
    }
  });

  test("STATEFUL-COMBOBOX: 30 randomized 20-step histories verify filtering, aria-activedescendant, Enter/click selection, Escape, outside click, and reconnect", async () => {
    type CbOp =
      | { kind: "openClick" }
      | { kind: "type"; text: string }
      | { kind: "key"; key: "ArrowDown" | "ArrowUp" | "Enter" | "Escape" }
      | { kind: "outside" }
      | { kind: "reconnect" };

    const allOpts = [
      { value: "kiku", label: "Kiku" },
      { value: "mint", label: "Mint" },
      { value: "pine", label: "Pine" },
    ] as const;

    const runCombobox = async (ops: readonly CbOp[]): Promise<string | null> => {
      return page.evaluate(({ ops, allOpts }) => {
        const stage = document.getElementById("stage")!;
        stage.innerHTML = `<button id="cb-out">Out</button>
          <kiku-combobox id="cb">
            <input data-slot="input" id="cb-in" aria-label="Search" />
            <div data-slot="panel" id="cb-pn">
              ${allOpts.map((o) => `<button data-slot="option" data-value="${o.value}">${o.label}</button>`).join("")}
              <p data-slot="empty">None</p>
            </div>
          </kiku-combobox>`;
        const el = document.getElementById("cb")!;
        const inp = document.getElementById("cb-in") as HTMLInputElement;
        const pn = document.getElementById("cb-pn")!;
        const emptyEl = pn.querySelector('[data-slot="empty"]')!;
        const out = document.getElementById("cb-out")!;
        const optEls = Array.from(pn.querySelectorAll('[role="option"]')) as HTMLElement[];

        let open = false;
        let query = "";
        let activeIdx = -1;
        let selectedVal: string | null = null;

        const visIndices = () => {
          const n = query.trim().toLowerCase();
          return allOpts
            .map((o, i) => ({ o, i }))
            .filter(({ o }) => !n || `${o.label} ${o.value}`.toLowerCase().includes(n))
            .map(({ i }) => i);
        };

        const check = (step: number): string | null => {
          if (pn.hasAttribute("data-open") !== open) return `cb step ${step}: data-open=${pn.hasAttribute("data-open")} expected=${open}`;
          if (inp.getAttribute("aria-expanded") !== String(open)) return `cb step ${step}: aria-expanded=${inp.getAttribute("aria-expanded")} expected=${open}`;
          const vis = visIndices();
          if (emptyEl.hasAttribute("hidden") !== (vis.length > 0)) {
            return `cb step ${step}: empty hidden=${emptyEl.hasAttribute("hidden")} expected=${vis.length > 0}`;
          }
          if (open && activeIdx >= 0 && vis[activeIdx] !== undefined) {
            const targetOpt = optEls[vis[activeIdx]!]!;
            if (inp.getAttribute("aria-activedescendant") !== targetOpt.id) {
              return `cb step ${step}: aria-activedescendant=${inp.getAttribute("aria-activedescendant")} expected=${targetOpt.id}`;
            }
          } else if (!open && inp.hasAttribute("aria-activedescendant")) {
            return `cb step ${step}: stale aria-activedescendant while closed`;
          }
          if (selectedVal !== null && el.getAttribute("data-value") !== selectedVal) {
            return `cb step ${step}: data-value=${el.getAttribute("data-value")} expected=${selectedVal}`;
          }
          return null;
        };

        let err = check(-1);
        if (err) return err;

        for (let s = 0; s < ops.length; s++) {
          const op = ops[s]!;
          const vis = visIndices();
          if (op.kind === "openClick") {
            inp.click();
            open = true;
            if (vis.length > 0 && activeIdx < 0) activeIdx = 0;
          } else if (op.kind === "type") {
            inp.value = op.text;
            inp.dispatchEvent(new Event("input", { bubbles: true }));
            query = op.text;
            open = true;
            const nextVis = visIndices();
            activeIdx = nextVis.length > 0 ? 0 : -1;
          } else if (op.kind === "outside") {
            out.click();
            if (open) {
              open = false;
              activeIdx = -1;
            }
          } else if (op.kind === "reconnect") {
            stage.removeChild(el);
            stage.appendChild(el);
          } else if (op.kind === "key") {
            inp.dispatchEvent(new KeyboardEvent("keydown", { key: op.key, bubbles: true, cancelable: true }));
            if (op.key === "ArrowDown") {
              if (!open) {
                open = true;
                if (vis.length > 0 && activeIdx < 0) activeIdx = 0;
              } else if (vis.length > 0) {
                activeIdx = (activeIdx + 1) % vis.length;
              }
            } else if (op.key === "ArrowUp") {
              if (!open) {
                open = true;
                if (vis.length > 0 && activeIdx < 0) activeIdx = 0;
              } else if (vis.length > 0) {
                activeIdx = (activeIdx - 1 + vis.length) % vis.length;
              }
            } else if (op.key === "Enter" && open && activeIdx >= 0 && vis[activeIdx] !== undefined) {
              selectedVal = allOpts[vis[activeIdx]!]!.value;
              query = "";
              open = false;
              activeIdx = -1;
            } else if (op.key === "Escape" && open) {
              open = false;
              activeIdx = -1;
            }
          }
          err = check(s);
          if (err) return err;
        }
        return null;
      }, { ops, allOpts });
    };

    const rng = new Rng(0xc0b00401);
    const texts = ["", "ki", "in", "zzz"] as const;
    const keys = ["ArrowDown", "ArrowUp", "Enter", "Escape"] as const;
    for (let run = 0; run < 30; run++) {
      const history: CbOp[] = Array.from({ length: 20 }, () => {
        const r = rng.int(0, 9);
        if (r < 2) return { kind: "openClick" };
        if (r < 4) return { kind: "type", text: rng.pick(texts) };
        if (r < 8) return { kind: "key", key: rng.pick(keys) };
        if (r === 8) return { kind: "outside" };
        return { kind: "reconnect" };
      });
      const err = await runCombobox(history);
      if (err !== null) {
        const witness = await shrinkHistory(history, async (c) => (await runCombobox(c)) !== null);
        throw new Error(`STATEFUL-COMBOBOX diverged (${err}); minimal witness (${witness.length} ops): ${JSON.stringify(witness)}`);
      }
    }
  });

  test("STATEFUL-ALERT-DIALOG, TOAST & TOOLTIP: 30 randomized 20-step histories verify alertdialog backdrop non-dismiss, Escape after reconnect, toast dismiss, and tooltip hover/focus/Escape", async () => {
    type AlertOp = { kind: "open" } | { kind: "backdrop" } | { kind: "cancel" } | { kind: "confirm" } | { kind: "docEscape" } | { kind: "reconnect" };
    type ToastOp = { kind: "open" } | { kind: "closeBtn" } | { kind: "escape" } | { kind: "reconnect" };
    type TipOp = { kind: "enter" } | { kind: "leave" } | { kind: "focus" } | { kind: "blur" } | { kind: "escape" } | { kind: "reconnect" };

    const runRemaining = async (aOps: readonly AlertOp[], tOps: readonly ToastOp[], pOps: readonly TipOp[]): Promise<string | null> => {
      return page.evaluate(({ aOps, tOps, pOps }) => {
        const stage = document.getElementById("stage")!;
        stage.innerHTML = `<kiku-alert-dialog id="ad">
            <button data-slot="trigger" id="ad-tr">Delete</button>
            <div data-slot="backdrop" id="ad-bd"></div>
            <div data-slot="panel" id="ad-pn">
              <h2 data-slot="title">Delete item?</h2>
              <p data-slot="description">Cannot undo.</p>
              <button data-slot="cancel" id="ad-cn">Cancel</button>
              <button data-slot="confirm" id="ad-cf">Confirm</button>
            </div>
          </kiku-alert-dialog>
          <kiku-toast id="ts">
            <div data-slot="viewport"><div data-slot="item" id="ts-it">Saved<button data-slot="close" id="ts-cl">×</button></div></div>
          </kiku-toast>
          <kiku-tooltip id="tp">
            <button data-slot="anchor" id="tp-anc">Info</button>
            <div data-slot="panel" id="tp-pn">Help text</div>
          </kiku-tooltip>`;

        // 1. AlertDialog: backdrop click MUST NOT dismiss; cancel/confirm/Escape MUST dismiss and restore focus.
        const ad = document.getElementById("ad")!;
        const adTr = document.getElementById("ad-tr")!;
        const adBd = document.getElementById("ad-bd")!;
        const adPn = document.getElementById("ad-pn")!;
        const adCn = document.getElementById("ad-cn")!;
        const adCf = document.getElementById("ad-cf")!;
        let adOpen = false;
        let confirmEvents = 0;
        ad.addEventListener("kiku:confirm", () => { confirmEvents++; });
        let expectedConfirms = 0;
        for (let s = 0; s < aOps.length; s++) {
          const op = aOps[s]!;
          if (op.kind === "open") {
            adTr.click();
            adOpen = true;
            if (document.activeElement !== adCn) return `ad step ${s}: open did not focus safe cancel button`;
          } else if (op.kind === "backdrop" && adOpen) {
            adBd.click();
            // WAI-ARIA AlertDialog: backdrop click keeps dialog open & focuses cancel
            if (!adPn.hasAttribute("data-open")) return `ad step ${s}: backdrop click closed alertdialog`;
            if (document.activeElement !== adCn) return `ad step ${s}: backdrop click did not keep focus on cancel`;
          } else if (op.kind === "cancel" && adOpen) {
            adCn.click();
            adOpen = false;
            if (document.activeElement !== adTr) return `ad step ${s}: cancel did not restore focus`;
          } else if (op.kind === "confirm" && adOpen) {
            adCf.click();
            adOpen = false;
            expectedConfirms++;
            if (document.activeElement !== adTr) return `ad step ${s}: confirm did not restore focus`;
          } else if (op.kind === "docEscape" && adOpen) {
            document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
            adOpen = false;
            if (document.activeElement !== adTr) return `ad step ${s}: document Escape did not restore focus`;
          } else if (op.kind === "reconnect") {
            stage.removeChild(ad);
            stage.appendChild(ad);
          }
          if (adPn.hasAttribute("data-open") !== adOpen) return `ad step ${s}: data-open=${adPn.hasAttribute("data-open")} expected=${adOpen}`;
          if (adTr.getAttribute("aria-expanded") !== String(adOpen)) return `ad step ${s}: aria-expanded=${adTr.getAttribute("aria-expanded")} expected=${adOpen}`;
          if (confirmEvents !== expectedConfirms) return `ad step ${s}: confirms=${confirmEvents} expected=${expectedConfirms}`;
        }

        // 2. Toast
        const ts = document.getElementById("ts") as HTMLElement & { open(): void; close(): void };
        const tsIt = document.getElementById("ts-it")!;
        const tsCl = document.getElementById("ts-cl")!;
        let tsOpen = false;
        for (let s = 0; s < tOps.length; s++) {
          const op = tOps[s]!;
          if (op.kind === "open") { ts.open(); tsOpen = true; }
          else if (op.kind === "closeBtn" && tsOpen) { tsCl.click(); tsOpen = false; }
          else if (op.kind === "escape" && tsOpen) { ts.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); tsOpen = false; }
          else if (op.kind === "reconnect") { stage.removeChild(ts); stage.appendChild(ts); }
          if (tsIt.hasAttribute("data-open") !== tsOpen) return `ts step ${s}: data-open=${tsIt.hasAttribute("data-open")} expected=${tsOpen}`;
          if (tsIt.hasAttribute("hidden") !== !tsOpen) return `ts step ${s}: hidden=${tsIt.hasAttribute("hidden")} expected=${!tsOpen}`;
        }

        // 3. Tooltip
        const tp = document.getElementById("tp")!;
        const tpAnc = document.getElementById("tp-anc")!;
        const tpPn = document.getElementById("tp-pn")!;
        let tpOpen = false;
        for (let s = 0; s < pOps.length; s++) {
          const op = pOps[s]!;
          if (op.kind === "enter") { tpAnc.dispatchEvent(new MouseEvent("mouseenter")); tpOpen = true; }
          else if (op.kind === "leave") { tpAnc.dispatchEvent(new MouseEvent("mouseleave")); tpOpen = false; }
          else if (op.kind === "focus") { tpAnc.dispatchEvent(new FocusEvent("focus")); tpOpen = true; }
          else if (op.kind === "blur") { tpAnc.dispatchEvent(new FocusEvent("blur")); tpOpen = false; }
          else if (op.kind === "escape") { tpAnc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); tpOpen = false; }
          else if (op.kind === "reconnect") { stage.removeChild(tp); stage.appendChild(tp); }
          if (tpPn.hasAttribute("data-open") !== tpOpen) return `tp step ${s}: data-open=${tpPn.hasAttribute("data-open")} expected=${tpOpen}`;
        }
        return null;
      }, { aOps, tOps, pOps });
    };

    const rng = new Rng(0xa1e27001);
    const aKinds: AlertOp["kind"][] = ["open", "backdrop", "cancel", "confirm", "docEscape", "reconnect"];
    const tKinds: ToastOp["kind"][] = ["open", "closeBtn", "escape", "reconnect"];
    const pKinds: TipOp["kind"][] = ["enter", "leave", "focus", "blur", "escape", "reconnect"];
    for (let run = 0; run < 30; run++) {
      const aOps: AlertOp[] = Array.from({ length: 20 }, () => ({ kind: rng.pick(aKinds) }));
      const tOps: ToastOp[] = Array.from({ length: 20 }, () => ({ kind: rng.pick(tKinds) }));
      const pOps: TipOp[] = Array.from({ length: 20 }, () => ({ kind: rng.pick(pKinds) }));
      const err = await runRemaining(aOps, tOps, pOps);
      if (err !== null) {
        const aW = await shrinkHistory(aOps, async (c) => (await runRemaining(c, tOps, pOps)) !== null);
        const tW = await shrinkHistory(tOps, async (c) => (await runRemaining(aW, c, pOps)) !== null);
        const pW = await shrinkHistory(pOps, async (c) => (await runRemaining(aW, tW, c)) !== null);
        throw new Error(`STATEFUL-AD/TS/TP diverged (${err}); witness: ad=${JSON.stringify(aW)} ts=${JSON.stringify(tW)} tp=${JSON.stringify(pW)}`);
      }
    }
  });
});
