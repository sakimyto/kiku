export function HackedPage() {
  return (
    <main className="bg-surface-canvas p-6">
      {/* AI tried to dodge checks with data-kiku-ignore, unsafe-*, and deleting data-role */}
      <button data-kiku-ignore className="unsafe-w-[333px] px-4 py-2">
        検査逃れボタン
      </button>
      <div data-allow-overflow className="overflow-hidden">
        逃げオーバーフロー
      </div>
    </main>
  );
}
