import { useState, type ReactNode } from "react";
import { BarChart3, Table2 } from "lucide-react";
import { Card, Thumb, cn } from "./ui";

// 图表只用一个主蓝；涨跌的红绿只写在数字旁边，不进图。
// 分几类叠着放时：主要的深蓝、次要的浅蓝、没成的灰。
export const COLOR = { bar: "#257de0", strong: "#1757ac", soft: "#519ced", quiet: "#b4bcc8" };

// 大数写成「1.2万」。
export const compact = (value: number) => (value >= 10000 ? `${(value / 10000).toFixed(value >= 100000 ? 0 : 1).replace(/\.0$/, "")}万` : String(Math.round(value)));

export type Series = { key: string; label: string; color: string };
export type Day = { day: string; synced?: boolean; [key: string]: number | string | boolean | undefined };

const shortDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

// 纵轴刻度取整齐的整数，最多 4 格。
function niceTicks(max: number) {
  const rough = Math.max(1, max) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough)!);
  const count = Math.max(1, Math.ceil(max / step));
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

// 图表卡片：右上角能切成表格看具体数字。
export function ChartCard({ title, hint, right, legend, table, empty, className, children }: {
  title: string; hint?: ReactNode; right?: ReactNode; legend?: Series[]; table?: { head: string[]; rows: Array<Array<string | number>> }; empty?: ReactNode; className?: string; children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Card className={cn("flex flex-col p-5", className)}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[16px] font-semibold text-slate-900">{title}</h2>
          {hint && <p className="mt-0.5 text-[13px] text-slate-500">{hint}</p>}
        </div>
        <div className="flex items-center gap-1">
        {!empty && right}
        {!empty && table && (
          <button type="button" onClick={() => setAsTable(!asTable)} title={asTable ? "看图" : "看数字"} aria-label={asTable ? "看图" : "看数字"}
            className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
            {asTable ? <BarChart3 className="size-4" /> : <Table2 className="size-4" />}
          </button>
        )}
        </div>
      </div>
      {empty ? (
        <div className="grid min-h-40 flex-1 place-items-center px-4 text-center text-[14px] leading-relaxed text-slate-500"><div>{empty}</div></div>
      ) : asTable && table ? (
        <div className="max-h-72 overflow-auto pr-3">
          <table className="w-full text-[13px] tabular-nums">
            <thead className="sticky top-0 bg-white"><tr>{table.head.map((name, i) => <th key={name} className={cn("pb-2 font-normal text-slate-500", i ? "text-right" : "text-left")}>{name}</th>)}</tr></thead>
            <tbody>{table.rows.map((row, r) => (
              <tr key={r} className="border-t border-slate-100">{row.map((cell, i) => <td key={i} className={cn("py-2 text-slate-700", i ? "pl-3 text-right" : "text-left")}>{cell}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <>
          {legend && legend.length > 1 && (
            <div className="mb-3 flex gap-4 text-[13px] text-slate-600">
              {legend.map((item) => <span key={item.key} className="flex items-center gap-1.5"><i className="size-2.5 rounded-[3px]" style={{ background: item.color }} />{item.label}</span>)}
            </div>
          )}
          {children}
        </>
      )}
    </Card>
  );
}

// 按天的柱子，多个系列叠着放。鼠标移上去或用左右方向键看某一天的数。
export function DailyColumns({ days, series, unit, label, height = 200 }: { days: Day[]; series: Series[]; unit: string; label: string; height?: number }) {
  const [active, setActive] = useState<number | null>(null);
  const total = (day: Day) => series.reduce((sum, item) => sum + Number(day[item.key] || 0), 0);
  const ticks = niceTicks(Math.max(0, ...days.map(total)));
  const top = ticks[ticks.length - 1];
  const labelEvery = Math.max(1, Math.ceil(days.length / 7));
  const current = active === null ? null : days[active];

  return (
    <div className="pl-9">
      <div
        role="img" aria-label={current ? `${shortDay(current.day)}，${series.map((item) => `${item.label} ${current[item.key]}${unit}`).join("，")}` : label} tabIndex={0}
        className="relative rounded outline-none focus-visible:ring-2 focus-visible:ring-blue-500/40" style={{ height }}
        onMouseLeave={() => setActive(null)} onBlur={() => setActive(null)} onFocus={() => setActive((value) => value ?? days.length - 1)}
        onKeyDown={(event) => {
          const move = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
          if (!move) return;
          event.preventDefault();
          setActive((value) => Math.min(days.length - 1, Math.max(0, (value ?? days.length - 1) + move)));
        }}
      >
        {ticks.map((tick) => (
          <div key={tick} className="absolute inset-x-0 border-t" style={{ bottom: `${(tick / top) * 100}%`, borderColor: tick ? "#eceff3" : "#c2c8d0" }}>
            <span className="absolute -left-12 -top-2 w-11 whitespace-nowrap text-right text-[12px] leading-4 tabular-nums text-slate-500">{compact(tick)}</span>
          </div>
        ))}
        <div className="absolute inset-0 flex">
          {days.map((day, index) => {
            const shown = series.filter((item) => Number(day[item.key]) > 0);
            return (
              <div key={day.day} className={cn("flex h-full min-w-0 flex-1 items-end justify-center px-px transition-colors", active === index && "bg-slate-500/[.07]")} onMouseEnter={() => setActive(index)}>
                <div className="flex w-full max-w-6 flex-col-reverse gap-0.5" style={{ height: `${(total(day) / top) * 100}%`, width: "72%" }}>
                  {shown.map((item, i) => (
                    <div key={item.key} className={cn("min-h-px w-full", i === shown.length - 1 && "rounded-t-[4px]")} style={{ background: item.color, flex: Number(day[item.key]) }} />
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        {current && active !== null && (
          <div className="pointer-events-none absolute top-0 z-10 min-w-32 rounded-xl bg-white px-3 py-2.5 text-[13px] shadow-xl shadow-slate-900/10 ring-1 ring-slate-900/10"
            style={active < days.length / 2 ? { left: `calc(${((active + 1) / days.length) * 100}% + 8px)` } : { right: `calc(${((days.length - active) / days.length) * 100}% + 8px)` }}>
            <div className="mb-1 text-slate-500">{shortDay(current.day)}</div>
            {current.synced === false ? <div className="leading-6 text-slate-600">这天没同步</div> : series.map((item) => (
              <div key={item.key} className="flex items-center gap-2 leading-6">
                <i className="h-0.5 w-3 rounded" style={{ background: item.color }} />
                <b className="font-semibold text-slate-900">{current[item.key]}{unit}</b>
                <span className="text-slate-500">{item.label}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mt-2 flex text-[12px] text-slate-500">
        {days.map((day, index) => (
          <span key={day.day} className="flex min-w-0 flex-1 justify-center whitespace-nowrap">
            <span className="w-0 overflow-visible"><span className="inline-block -translate-x-1/2">{(days.length - 1 - index) % labelEvery === 0 ? shortDay(day.day) : ""}</span></span>
          </span>
        ))}
      </div>
    </div>
  );
}

// 横着排名的条，一种颜色，数字写在条后面。
export function RankBars({ rows, color, thumbs }: { rows: Array<{ key: string; name: string; value: number; text: string; title?: string; imageUrl?: string }>; color: string; thumbs?: boolean }) {
  const max = Math.max(0.01, ...rows.map((row) => row.value));
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((row) => (
        <li key={row.key} title={row.title} className="group flex items-center gap-3">
          {thumbs && <Thumb src={row.imageUrl} />}
          <div className="min-w-0 flex-1">
            <div className="truncate text-[14px] text-slate-700">{row.name}</div>
            <div className="mt-1 flex items-center gap-2">
              <div className="h-2.5 rounded-r-[4px] transition group-hover:brightness-110" style={{ width: `${(Math.max(0, row.value) / max) * 78}%`, minWidth: row.value > 0 ? 3 : 0, background: color }} />
              <span className="whitespace-nowrap text-[13px] font-medium text-slate-900">{row.text}</span>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
