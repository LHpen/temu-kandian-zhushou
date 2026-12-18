import { useContext, useState } from "react";
import { ArrowRight, Check, Copy, RefreshCw } from "lucide-react";
import { call, openDashboard, startShopSync } from "../api";
import { useScope } from "../scope";
import { Button, Card, Select, Thumb, dateTime, useToast } from "../ui";
import { PickContext } from "./ProductPicker";

// 先列几个，多的点一下再看。
const FIRST = 5;

// 对话的开头：今天先动哪几个商品，每个说清为什么、怎么动。总数在大页面看。
// 固定看近 7 天；处理过的点一下先收起来，7 天内不再提醒。
export function Opening({ todo, pending, refresh }: { todo: any; pending: number; refresh: () => void }) {
  const toast = useToast();
  const pick = useContext(PickContext);
  const { mallId, setMallId } = useScope();
  const [all, setAll] = useState(false);
  const fail = (err: any) => toast(String(err?.message || err), "error");
  const sync = () => startShopSync().catch(fail);
  if (!todo.ready) {
    return (
      <Card className="p-5 text-center">
        <p className="text-[15px] leading-relaxed text-slate-700">先把你店里的数据读过来，读完告诉你今天先动哪几个商品。</p>
        <Button variant="primary" className="mt-4" onClick={sync}>读店铺数据</Button>
        <p className="mt-3 text-[13px] text-slate-500">先在这个浏览器里登录 Temu。只读，不会改你的店。</p>
      </Card>
    );
  }
  const { rows, total, aside, stores, totals, changes, missingCost, syncedAt } = todo;
  const old = Date.now() - Date.parse(syncedAt) > 36 * 3600e3;
  const change = changes.orders == null ? null : Math.round(changes.orders * 100);
  const done = (row: any) => call("shop.done", { key: row.key, kinds: row.kinds }).then(refresh, fail);
  const back = () => call("shop.done", {}).then(refresh, fail);
  const copy = (id: string) => navigator.clipboard.writeText(id).then(() => toast("商品编号复制好了，去 Temu 搜"), () => toast("没复制成", "error"));
  const extra = [
    pending > 0 && { tab: "afterSales", text: `${pending} 单售后等你处理` },
    missingCost > 0 && { tab: "costs", text: `${missingCost} 个出单的商品没填进价，不知道赚不赚` },
  ].filter(Boolean) as Array<{ tab: string; text: string }>;
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-[17px] font-semibold text-slate-900">{total ? "今天先动这几个" : "今天没有要急着动的商品"}</h2>
          <p className="mt-0.5 text-[13px] leading-relaxed text-slate-500">
            近 7 天出了 {totals.orders} 单{change ? `，比前 7 天${change < 0 ? "少" : "多"} ${Math.abs(change)}%` : ""}。
            <span className={old ? "text-amber-700" : undefined}>{dateTime(syncedAt)} 读的{old && "，有点旧了，先更新"}</span>
          </p>
        </div>
        <button type="button" aria-label="更新店铺数据" title="会打开 Temu 商品流量页再读一次" onClick={sync} className="-mr-1 grid size-9 shrink-0 place-items-center rounded-lg text-slate-500 hover:bg-slate-200/60 hover:text-slate-900"><RefreshCw className="size-4" /></button>
      </div>
      {(stores.length > 1 || mallId) && (
        <Select aria-label="店铺" className="w-fit" value={mallId} onChange={(event) => setMallId(event.target.value)}>
          <option value="">全部店铺</option>
          {stores.map((store: any) => <option key={store.mallId} value={store.mallId}>{store.storeName}</option>)}
        </Select>
      )}
      {(rows.length > 0 || extra.length > 0) && (
        <Card className="px-4 py-1">
          <ul className="divide-y divide-slate-100">
            {(all ? rows : rows.slice(0, FIRST)).map((row: any) => (
              <li key={row.key} className="flex items-start gap-3 py-3">
                <Thumb src={row.imageUrl} />
                <div className="min-w-0 flex-1">
                  <button type="button" title={`分析这个商品：${row.name}`} onClick={() => pick?.({ key: row.key, productId: row.productId, name: row.name })} className="block max-w-full truncate text-left text-[14px] font-medium text-slate-900 hover:text-blue-700">{row.name}</button>
                  <p className="mt-0.5 text-[13px] leading-relaxed text-slate-600">{row.reasons.join("；")}{stores.length > 1 && !mallId && <span className="text-slate-500">（{row.storeName}）</span>}</p>
                  <p className="text-[13px] leading-relaxed text-slate-900">{row.advice}</p>
                  <div className="-ml-1.5 mt-0.5 flex text-[12px] text-slate-500">
                    <button type="button" title={`${row.productId}，复制了去 Temu 搜`} onClick={() => copy(row.productId)} className="inline-flex h-8 items-center gap-1 rounded-md px-1.5 hover:text-slate-900"><Copy className="size-3" />复制编号</button>
                    <button type="button" title="先收起来，7 天内不再提醒" aria-label={`处理了：${row.name}`} onClick={() => done(row)} className="inline-flex h-8 items-center gap-1 rounded-md px-1.5 hover:text-slate-900"><Check className="size-3.5" />处理了</button>
                  </div>
                </div>
              </li>
            ))}
            {!all && rows.length > FIRST && <li><button type="button" onClick={() => setAll(true)} className="w-full py-3 text-[13px] text-slate-500 hover:text-slate-900">再看 {rows.length - FIRST} 个</button></li>}
            {all && total > rows.length && <li className="py-3 text-center text-[12px] text-slate-500">一共 {total} 个，先列最要紧的 {rows.length} 个</li>}
            {extra.map((item) => <li key={item.tab}><button type="button" onClick={() => openDashboard(item.tab)} className="flex w-full items-center justify-between gap-2 py-3 text-left text-[13px] text-slate-700 hover:text-blue-700">{item.text}<ArrowRight className="size-3.5 shrink-0" /></button></li>)}
          </ul>
        </Card>
      )}
      {aside > 0 && <p className="text-center text-[12px] text-slate-500">{aside} 个你处理过了，先收着。<button type="button" onClick={back} className="text-blue-600 hover:underline">拿回来</button></p>}
    </section>
  );
}
