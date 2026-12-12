import { expect, test } from "bun:test";
import { saveStudioHandoff, studioTabs, takeStudioHandoff, type StudioDraft } from "../site/studio-handoff.ts";

const draft: StudioDraft = { tab: "check", code: "<p>下書き 📝</p>", tokens: "", brand: "#226655", format: "auto",
  sample: "brokenModal", url: "http://localhost:3000", mobile: true, dark: false, focusOrder: true };
function fixture() {
  let value: string | null = null;
  return { getItem: () => value, setItem: (_: string, next: string) => { value = next; }, removeItem: () => { value = null; } };
}

test("a draft transfers once to its intended route, including empty and non-ASCII inputs", () => {
  for (const tab of studioTabs) for (const path of ["/studio/", "/ja/studio/"]) {
    const storage = fixture(), state = { ...draft, tab };
    expect(takeStudioHandoff(storage, path)).toBeUndefined();
    saveStudioHandoff(storage, path, state);
    expect(takeStudioHandoff(storage, path)).toEqual(state);
    expect(takeStudioHandoff(storage, path)).toBeUndefined();
    saveStudioHandoff(storage, path, state);
    expect(takeStudioHandoff(storage, "/another-page/")).toBeUndefined();
    expect(takeStudioHandoff(storage, path)).toBeUndefined();
  }
});

test("malformed or invalid transfers are consumed without changing the workspace", () => {
  const path = "/studio/";
  for (const data of ["not JSON", "null", "42", JSON.stringify({ path, draft: { ...draft, dark: "false" } }),
    JSON.stringify({ path, draft: { ...draft, code: null } }), JSON.stringify({ path, draft: { ...draft, tab: "unknown" } })]) {
    const storage = fixture();
    storage.setItem("", data);
    expect(takeStudioHandoff(storage, path)).toBeUndefined();
    expect(storage.getItem()).toBeNull();
  }
});
