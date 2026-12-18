import { useEffect, useState } from "react";
import { Author, cn } from "./ui";
import { Backup } from "./Backup";
import { Board } from "./pages/Board";
import { Costs } from "./pages/Costs";
import { Rules } from "./pages/Rules";
import { RECORD_KINDS, Records } from "./pages/Records";
import { ScopeProvider } from "./scope";

export type Tab = "board" | "costs" | "rules" | "records";

// 核价、活动、加速、售后合在「做过的记录」里，放最后，平时不用看；#pricing 这些老地址还认，进去就挑好那一类。
const NAV: Array<{ tab: Tab; label: string }> = [
  { tab: "board", label: "数据看板" },
  { tab: "costs", label: "商品成本" },
  { tab: "rules", label: "规则设置" },
  { tab: "records", label: "做过的记录" },
];

// 侧栏打开大页面时会带上页面名；没带或不认得就开看板。
const readTab = (): Tab => {
  const value = location.hash.replace(/^#/, "");
  if (RECORD_KINDS.some(([key]) => key === value)) return "records";
  return NAV.find((item) => item.tab === value)?.tab || "board";
};

export function App() {
  const [tab, setTab] = useState<Tab>(readTab);
  useEffect(() => {
    const onHash = () => { setTab(readTab()); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/85 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-4 px-6">
          <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap">
            <img src="icons/icon-48.png" alt="" className="size-8 rounded-[9px]" />
            <div className="text-[15px] font-semibold text-slate-900">看店助手 · 中控台</div>
          </div>
          <nav className="flex h-full min-w-0 items-center overflow-x-auto [scrollbar-width:none]">
            {NAV.map(({ tab: key, label }) => {
              const active = tab === key;
              return (
              <a
                key={key}
                href={`#${key}`}
                className={cn(
                  "relative flex h-full shrink-0 items-center px-3 text-[14px] transition lg:px-4",
                  active ? "font-semibold text-slate-900" : "text-slate-500 hover:text-slate-800",
                )}
              >
                {label}
                {active && <span className="absolute inset-x-4 bottom-0 h-[3px] rounded-full bg-blue-600" />}
              </a>
              );
            })}
          </nav>
          <Backup />
        </div>
      </header>
      <main className="mx-auto max-w-5xl px-6 pb-28 pt-8">
        <ScopeProvider>
          {tab === "board" && <Board />}
          {tab === "records" && <Records />}
        </ScopeProvider>
        {tab === "costs" && <Costs />}
        {tab === "rules" && <Rules />}
        <Author className="mt-10" />
      </main>
    </div>
  );
}
