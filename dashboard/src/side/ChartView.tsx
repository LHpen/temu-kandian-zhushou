import { useContext, useState } from "react";
import { Copy } from "lucide-react";
import { openDashboard } from "../api";
import type { Chart } from "../ask";
import { COLOR, DailyColumns } from "../charts";
import { Change } from "../pages/Board";
import { Thumb, cn, useToast } from "../ui";
import { PickContext } from "./ProductPicker";

const METRIC: Record<string, string> = { exposure: "曝光", clicks: "点击", carts: "加购", orders: "出单" };

// 先列几条，多的点一下再看。
const FIRST = 5;

// 对话里的图：每天走势的柱子、几个商品或原因比长短的横条、两两对比。
export function ChartView({ chart }: { chart: Chart }) {
  const toast = useToast();
  const pick = useContext(PickContext);
  const [all, setAll] = useState(false);
  if (chart.kind === "trend") {
    const label = METRIC[chart.metric];
    return (
      <figure>
        <figcaption className="mb-3 text-[12px] text-slate-500">{chart.title}</figcaption>
        <DailyColumns days={chart.days} series={[{ key: chart.metric, label, color: COLOR.bar }]} unit={chart.metric === "orders" ? " 单" : ""} label={`每天${label}柱状图`} height={120} />
      </figure>
    );
  }
  if (chart.kind === "pairs") {
    const color = (index: number) => (index === chart.main ? COLOR.bar : COLOR.quiet);
    return (
      <figure>
        <figcaption className="text-[12px] text-slate-500">{chart.title}</figcaption>
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-slate-600">
          {chart.legend.map((name, index) => <span key={index} className="flex min-w-0 items-center gap-1.5"><i className="size-2 shrink-0 rounded-[2px]" style={{ background: color(index) }} /><span className="truncate">{name}</span></span>)}
        </div>
        <ul className="mt-1 divide-y divide-slate-100">
          {chart.rows.map((row) => {
            const top = Math.max(...row.values) || 1;
            return (
              <li key={row.name} className="flex items-center gap-3 py-2 text-[12px]">
                <span className="w-16 shrink-0 text-[13px] leading-snug text-slate-700">{row.name}</span>
                <div className="min-w-0 flex-1 space-y-0.5">
                  {row.values.map((value, index) => (
                    <div key={index} className="flex items-center gap-2">
                      <i className="h-2 rounded-r-[4px]" style={{ width: `${(value / top) * 65}%`, minWidth: value > 0 ? 3 : 0, background: color(index) }} />
                      <span className={cn("whitespace-nowrap tabular-nums", index === chart.main ? "font-medium text-slate-900" : "text-slate-500")}>{row.texts[index]}</span>
                    </div>
                  ))}
                </div>
                {row.change !== undefined && <span className="w-14 shrink-0 text-right"><Change value={row.change} before="上一期" /></span>}
              </li>
            );
          })}
        </ul>
      </figure>
    );
  }
  // 比率都小于 1，尺子按图里最大的那个定。
  const max = Math.max(...chart.rows.flatMap((row) => row.bars.map((bar) => bar.value))) || 1;
  const copy = (id: string) => navigator.clipboard.writeText(id).then(() => toast("商品编号复制好了，去 Temu 搜"), () => toast("没复制成", "error"));
  return (
    <figure>
      {chart.title && <figcaption className="text-[12px] text-slate-500">{chart.title}</figcaption>}
      <ul className="divide-y divide-slate-100">
        {!chart.thumbs ? chart.rows.map((row) => (
          <li key={row.key} className="flex items-center gap-3 py-2 text-[13px]">
            <span className="w-20 shrink-0 truncate text-slate-700" title={row.name}>{row.name}</span>
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <i className="h-2 rounded-r-[4px]" style={{ width: `${(row.bars[0].value / max) * 55}%`, minWidth: row.bars[0].value > 0 ? 3 : 0, background: row.bars[0].quiet ? COLOR.quiet : COLOR.bar }} />
              <span className="whitespace-nowrap text-slate-600">{row.bars[0].text}</span>
            </span>
          </li>
        )) : (all ? chart.rows : chart.rows.slice(0, FIRST)).map((row) => (
          <li key={row.key} className="flex items-start gap-3 py-2.5">
            <Thumb src={row.imageUrl} />
            <div className="min-w-0 flex-1">
              {row.productId
                ? (
                  <div className="flex items-center gap-1">
                    <button type="button" title={`分析这个商品：${row.name}`} disabled={!pick} onClick={() => pick?.({ key: row.key, productId: row.productId!, name: row.name })} className="min-w-0 truncate text-left text-[14px] text-slate-900 enabled:hover:text-blue-700">{row.name}</button>
                    <button type="button" aria-label="复制商品编号" title="复制商品编号，去 Temu 搜" onClick={() => copy(row.productId!)} className="-my-1 grid size-7 shrink-0 place-items-center rounded-md text-slate-400 hover:text-slate-900"><Copy className="size-3.5" /></button>
                  </div>
                )
                : <div className="truncate text-[14px] text-slate-900">{row.name}</div>}
              {row.bars.map((bar) => (
                <div key={bar.text} className="mt-1 flex items-center gap-2">
                  <div className="h-2 rounded-r-[4px]" style={{ width: `${(bar.value / max) * 58}%`, minWidth: bar.value > 0 ? 3 : 0, background: bar.quiet ? COLOR.quiet : COLOR.bar }} />
                  <span className="whitespace-nowrap text-[12px] text-slate-600">{bar.text}</span>
                </div>
              ))}
              {row.facts && <div className="mt-1 text-[12px] tabular-nums text-slate-500">{row.facts}</div>}
              {row.needCost
                ? <button type="button" onClick={() => openDashboard("costs")} className="mt-1 text-[12px] text-blue-600 hover:underline">填进价，看赚多少</button>
                : row.note && <div className={cn("mt-1 text-[12px] leading-relaxed", row.warn ? "text-red-600" : "text-slate-700")}>{row.note}</div>}
            </div>
          </li>
        ))}
      </ul>
      {chart.thumbs && !all && chart.rows.length > FIRST && <button type="button" onClick={() => setAll(true)} className="w-full border-t border-slate-100 pt-2.5 text-[13px] text-slate-500 hover:text-slate-900">再看 {chart.rows.length - FIRST} 个</button>}
    </figure>
  );
}
