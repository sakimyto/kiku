import { kiku } from "../../src/ui.ts";

export function CleanPage() {
  return (
    <main className="bg-surface-canvas p-6 flex flex-col gap-4">
      <p className="text-ink-primary text-base">正常な見出しと本文</p>
      <button className={kiku("button", { variant: "primary", size: "md" }, "w-full md:w-auto")}>
        保存する
      </button>
      <input
        className="border-border-default bg-surface-canvas text-ink-primary focus-visible:outline-2 disabled:opacity-50 aria-invalid:border-border-default"
        aria-label="名前"
      />
      <button
        commandfor="clean-popover"
        command="toggle-popover"
        className="px-4 py-2 focus-visible:outline-2 aria-expanded:bg-surface-card"
      >
        ヘルプ
      </button>
    </main>
  );
}
