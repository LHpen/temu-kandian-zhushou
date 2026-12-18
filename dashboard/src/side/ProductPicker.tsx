import { createContext, useEffect, useRef, useState } from "react";
import { Check, Search, X } from "lucide-react";
import { compact } from "../charts";
import { Button, Thumb, cn, useData } from "../ui";

// 挑出来单独分析的商品：挑一个问它怎么样，挑几个放一起比。
export type Picked = { key: string; productId: string; name: string };
export const PICK_MAX = 5;
// 图里的商品点一下就能接着问它；没有提供时（大页面）商品名只能看。
export const PickContext = createContext<((product: Picked) => void) | null>(null);

export function ProductPicker({ mallId, value, search = "", onDone, onClose }: { mallId: string; value: Picked[]; search?: string; onDone: (products: Picked[]) => void; onClose: () => void }) {
  const [text, setText] = useState(search);
  const [query, setQuery] = useState(search);
  const [chosen, setChosen] = useState(value);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { const timer = setTimeout(() => setQuery(text.trim()), 200); return () => clearTimeout(timer); }, [text]);
  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.isComposing) onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  const { data, error } = useData<any>("ask.products", { period: "week", mallId, query, sort: "exposure", limit: 50, anyTime: true });
  const rows: any[] = data?.rows || [];
  const stores = new Set(rows.map((row) => row.mallId)).size > 1;
  const toggle = (row: any) => setChosen((list) => (list.some((item) => item.key === row.key) ? list.filter((item) => item.key !== row.key) : list.length < PICK_MAX ? [...list, { key: row.key, productId: row.productId, name: row.name }] : list));
  return (
    <>
      <div className="fixed inset-0 z-40 bg-slate-900/25" onClick={onClose} />
      <section role="dialog" aria-modal="true" aria-label="选商品" className="fixed inset-x-0 bottom-0 top-16 z-50 flex flex-col rounded-t-2xl bg-white shadow-xl shadow-slate-900/15">
        <div className="flex items-center justify-between pl-4 pr-2 pt-2">
          <h2 className="text-[15px] font-semibold text-slate-900">选商品，最多 {PICK_MAX} 个</h2>
          <button type="button" aria-label="关掉" onClick={onClose} className="grid size-9 place-items-center rounded-lg text-slate-500 hover:text-slate-900"><X className="size-4" /></button>
        </div>
        <label className="mx-4 mt-1 flex h-10 shrink-0 items-center gap-2 rounded-xl border border-slate-200 px-3 focus-within:border-blue-500">
          <Search className="size-4 shrink-0 text-slate-500" />
          <input ref={inputRef} value={text} onChange={(event) => setText(event.target.value)} aria-label="搜商品" placeholder="贴商品名或编号就能搜" className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-slate-900 outline-none placeholder:text-slate-500" />
        </label>
        <ul className="mt-2 min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto overscroll-contain px-4">
          {rows.map((row) => {
            const on = chosen.some((item) => item.key === row.key);
            return (
              <li key={row.key}>
                <button type="button" aria-pressed={on} disabled={!on && chosen.length >= PICK_MAX} onClick={() => toggle(row)} className="flex w-full items-center gap-3 py-2.5 text-left disabled:opacity-40">
                  <Thumb src={row.imageUrl} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] text-slate-900">{row.name}</span>
                    <span className="mt-0.5 block truncate text-[12px] tabular-nums text-slate-500">{row.quiet ? "近 7 天没有曝光" : `曝光 ${compact(row.exposure)} · 点击 ${compact(row.clicks)} · 出单 ${row.orders}`}{rows.some((other) => other !== row && other.name === row.name) && ` · 编号 ${row.productId}`}{stores && ` · ${row.storeName}`}</span>
                  </span>
                  <span className={cn("grid size-5 shrink-0 place-items-center rounded-full border", on ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300")}>{on && <Check className="size-3.5" />}</span>
                </button>
              </li>
            );
          })}
          {data && !rows.length && <li className="py-10 text-center text-[14px] text-slate-500">{query ? `没找到「${query}」。只能搜到近 30 天有过曝光的商品` : "近 7 天还没有商品有曝光"}</li>}
          {error && <li className="py-10 text-center text-[14px] text-red-600">{error}</li>}
          {data?.total > rows.length && <li className="py-3 text-center text-[12px] text-slate-500">先列曝光最多的 {rows.length} 个，别的搜名字</li>}
        </ul>
        <div className="flex shrink-0 gap-2 border-t border-slate-200/70 px-4 py-3">
          {value.length > 0 && <Button onClick={() => onDone([])}>不选了</Button>}
          <Button variant="primary" className="flex-1" disabled={!chosen.length} onClick={() => onDone(chosen)}>{chosen.length > 1 ? `比这 ${chosen.length} 个` : "分析它"}</Button>
        </div>
      </section>
    </>
  );
}
