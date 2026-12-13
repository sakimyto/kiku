// SPDX-License-Identifier: MIT
import type { Browser, Page } from "playwright-core";

type EditKey = "Home" | "End";
type EditCheck = { key: EditKey; blocked: boolean };

// macOS engines differ on plain Home/End. Verify the native behavior once on
// a blank page in its own context, without sending any app content to it.
const controls = new WeakMap<Browser, Promise<EditKey[]>>();
async function nativeKeys(browser: Browser): Promise<EditKey[]> {
  const control = await browser.newPage();
  try {
    await control.setContent('<input value="abc">');
    const supported: EditKey[] = [];
    for (const key of ["Home", "End"] as const) {
      await control.evaluate(() => {
        const field = document.querySelector("input")!;
        field.focus();
        field.setSelectionRange(1, 1);
      });
      await control.keyboard.press(key);
      const position = await control.evaluate(() => document.querySelector("input")!.selectionStart);
      if (position === (key === "Home" ? 0 : 3)) supported.push(key);
    }
    return supported;
  } finally {
    await control.close();
  }
}

export async function probeComboboxEditing(page: Page, selector: string, adapter: string, remaining: () => number) {
  const checks: EditCheck[] = [];
  const browser = page.context().browser();
  if (!browser) return checks;
  // Keep the value and all caret offsets in the page. Never type into the field.
  const observation = await page.evaluateHandle(
    ({ selector, adapter }) => {
      const probe = window.__kikuProbe;
      const input = probe.queryComposed(selector);
      if (!(input instanceof HTMLInputElement) || (input.type !== "text" && input.type !== "search")) return;
      if (!input.value || input.selectionStart === null) return;
      const value = input.value;
      const ready = () =>
        input === document.activeElement &&
        input === probe.queryComposed(selector) &&
        (input.type === "text" || input.type === "search") &&
        input.matches('[role="combobox"][aria-autocomplete="list"][aria-expanded="false"]') &&
        !input.getAttribute("aria-activedescendant") &&
        input.value === value &&
        !input.closest(
          ":disabled, [inert], [readonly], [aria-disabled=true], [aria-readonly=true], [aria-busy=true]"
        ) &&
        getComputedStyle(input).direction === "ltr" &&
        !probe.isStillOpen(selector, adapter, "combobox");
      if (!ready()) return;

      const start = input.selectionStart,
        end = input.selectionEnd,
        direction = input.selectionDirection;
      let event: KeyboardEvent | undefined;
      let from = 0;
      let prepared = false;
      const capture = (e: KeyboardEvent) => {
        if (
          e.isTrusted &&
          e.target === input &&
          !e.isComposing &&
          input.selectionStart === from &&
          input.selectionEnd === from
        )
          event = e;
      };
      return {
        prepare(key: string) {
          if (!ready()) return false;
          from = key === "Home" ? value.length : 0;
          prepared = true;
          input.setSelectionRange(from, from);
          event = undefined;
          window.__kikuKeyProbeControl?.("start");
          window.addEventListener("keydown", capture, true);
          return true;
        },
        seal() {
          window.removeEventListener("keydown", capture, true);
          window.__kikuKeyProbeControl?.("seal");
          return event?.defaultPrevented;
        },
        read(key: string) {
          if (
            !ready() ||
            event?.key !== key ||
            window.__kikuKeyProbeControl?.("read").pending !== 0 ||
            input.selectionStart !== input.selectionEnd
          )
            return;
          if (input.selectionStart === value.length - from) return "moved";
          if (event.defaultPrevented && input.selectionStart === from) return "blocked";
        },
        restore() {
          if (!prepared) return;
          window.removeEventListener("keydown", capture, true);
          window.__kikuKeyProbeControl?.("stop");
          if (ready()) input.setSelectionRange(start, end, direction ?? "none");
        },
      };
    },
    { selector, adapter }
  );
  try {
    if (!(await observation.evaluate((o) => !!o))) return checks;
    if (!controls.has(browser)) {
      // A transient failure on the blank page must not poison later runs.
      controls.set(
        browser,
        nativeKeys(browser).catch((error) => {
          controls.delete(browser);
          throw error;
        })
      );
    }
    for (const key of await controls.get(browser)!) {
      if (remaining() < 250 || !(await observation.evaluate((o, key) => o?.prepare(key), key))) break;
      await page.keyboard.press(key);
      const cancelled = await observation.evaluate((o) => o?.seal());
      // A cancelled key may still hand off selection asynchronously.
      if (cancelled) await page.waitForTimeout(150);
      const result = await observation.evaluate((o, key) => o?.read(key), key);
      if (!result) break;
      checks.push({ key, blocked: result === "blocked" });
    }
    return checks;
  } finally {
    await observation.evaluate((o) => o?.restore()).catch(() => {});
    await observation.dispose();
  }
}
