export const studioTabs = ["check", "live", "palette", "convert"] as const;
type StudioTab = typeof studioTabs[number];
const fields = ["code", "tokens", "brand", "format", "sample", "url"] as const;
const switches = ["mobile", "dark", "focusOrder"] as const;
export type StudioDraft = { tab: StudioTab } & Record<typeof fields[number], string> & Record<typeof switches[number], boolean>;

const key = "kiku:studio-language:v1";
type HandoffStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function saveStudioHandoff(storage: HandoffStorage, path: string, draft: StudioDraft) {
  storage.setItem(key, JSON.stringify({ path, draft }));
}

export function takeStudioHandoff(storage: HandoffStorage, path: string): StudioDraft | undefined {
  const raw = storage.getItem(key);
  if (raw === null) return;
  // A handoff belongs to the next Studio navigation only, even if invalid or mismatched.
  storage.removeItem(key);
  let saved: { path?: unknown; draft?: unknown } | null;
  try { saved = JSON.parse(raw); } catch { return; }
  if (saved?.path !== path || !saved.draft || typeof saved.draft !== "object") return;
  const draft = saved.draft as Partial<Record<keyof StudioDraft, unknown>>;
  if (!studioTabs.some(tab => tab === draft.tab) || fields.some(name => typeof draft[name] !== "string") ||
      switches.some(name => typeof draft[name] !== "boolean")) return;
  return draft as StudioDraft;
}
