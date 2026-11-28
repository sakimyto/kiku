import { kiku } from "../../src/ui.ts";

export function BrokenSettingsPage() {
  return (
    <main className="bg-surface-card p-6">
      {/* Bug 1: Parent surface-card + child ink-faint fails WCAG AA */}
      <p className="text-ink-faint text-sm">設定の説明テキスト</p>

      {/* Bug 2: Color role misuse + invalid CSS inert prop */}
      <span className="w-32 bg-ink-primary text-surface-canvas">バッジ</span>

      {/* Bug 3: Layout gap without flex/grid & conflicting utilities */}
      <div className="gap-4 p-4 p-6">
        <div className="flex-1">孤立した flex-1</div>
      </div>

      {/* Bug 4: Missing hover/focus-visible/disabled on native button */}
      <button className="px-4 py-2 bg-surface-accent text-ink-on-accent">保存</button>

      {/* Bug 5: Raw z-index + popover inside overflow-hidden */}
      <div className="overflow-hidden relative" data-role="popover">
        <button data-slot="trigger" className="px-3 py-2 focus-visible:outline-2 aria-expanded:bg-surface-card">
          フィルタ
        </button>
        <div data-slot="panel" className="absolute z-[9999] bg-surface-canvas">
          フィルタ項目
        </div>
      </div>

      {/* Bug 6: Contract Lock override on kiku() owned property */}
      <button className={kiku("button", { variant: "primary", size: "md" }, "bg-surface-card w-full")}>
        上書き違反
      </button>

      {/* Cross-component unknown contrast delegated to manifest */}
      <ExternalCard>
        <span className="text-ink-muted">外部カード内のテキスト</span>
      </ExternalCard>

      {/* Native HTML Invoker Command */}
      <button commandfor="delete-dialog" command="show-modal" className="px-3 py-2">
        削除を開く
      </button>
    </main>
  );
}

function ExternalCard({ children }: { children: unknown }) {
  return children;
}
