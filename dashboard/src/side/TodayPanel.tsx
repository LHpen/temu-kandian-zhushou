import { useEffect, useState, type ReactNode } from "react";
import { ChartColumn, ExternalLink, Loader2, RefreshCw, X } from "lucide-react";
import { openDashboard, openTemu, readAutoRun, startShopSync, type AutoRun } from "../api";
import type { Chart } from "../ask";
import { COLOR, compact } from "../charts";
import { useScope } from "../scope";
import { Button, cn, useData, useToast } from "../ui";
import { ChartView } from "./ChartView";

const dayOf = (at: string | number) => { const time = new Date(at).getTime(); return Number.isFinite(time) ? new Date(time + 8 * 3600e3).toISOString().slice(0, 10) : ""; };
const isToday = (at: string | number) => Boolean(at) && dayOf(at) === dayOf(Date.now());
const clock = (at: string | number) => new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
const words = (parts: Array<[string, number]>) => parts.filter(([, count]) => count > 0).map(([name, count]) => `${name} ${count}`).join("，");
const METRICS = [["exposure", "曝光"], ["clicks", "点击"], ["carts", "加购"], ["orders", "出单"]] as const;

// 右上角的小图标：点开看今天的数据图表和今天自动化，再点收起。有一步没成时图标上有红点。操作仍在 Temu 页面上点，这里只有个「去 Temu 运营」带路。
export function TodayPanel({ refresh }: { refresh: number }) {
  const toast = useToast();
  const { mallId } = useScope();
  const [open, setOpen] = useState(false);
  const [run, setRun] = useState<AutoRun | null>(null);
  const body = { range: "today", mallId };
  const pricing = useData<any>("records.pricing", body, [refresh]);
  const activity = useData<any>("records.activity", body, [refresh]);
  const flow = useData<any>("records.flow", body, [refresh]);
  const today = useData<any>("shop.summary", { period: "today", mallId }, [refresh]);
  const yesterday = useData<any>("shop.summary", { period: "yesterday", mallId }, [refresh]);
  useEffect(() => { let alive = true; readAutoRun().then((value) => { if (alive) setRun(value); }, () => {}); return () => { alive = false; }; }, [refresh, open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const ready = pricing.data && activity.data && flow.data && today.data && yesterday.data;
  const last = run && isToday(run.at) ? run : null;
  const missed = last?.results.filter((item) => item.status === "fail").length || 0;
  const sync = () => startShopSync().catch((err) => toast(String(err?.message || err), "error"));
  const goTemu = () => openTemu().then((opened) => { if (opened) setOpen(false); else toast("这里是模拟数据，装上插件后点它会打开 Temu 后台"); }, (err) => toast(String(err?.message || err), "error"));
  return (
    <>
      <button type="button" aria-label="今天的数据" title="今天的数据" aria-expanded={open} onClick={() => setOpen(!open)} className={cn("relative grid size-9 place-items-center rounded-lg", open ? "bg-blue-50 text-blue-700" : "hover:text-slate-900")}>
        <ChartColumn className="size-4" />
        {(missed > 0 || last?.broken) && <i className="absolute right-1.5 top-1.5 size-2 rounded-full bg-red-600 ring-2 ring-white" />}
      </button>
      {open && (
        <>
          <div className="fixed inset-x-0 bottom-0 top-12 z-30 bg-slate-900/25" onClick={() => setOpen(false)} />
          <section role="dialog" aria-label="今天的数据" className="fixed inset-x-0 top-12 z-40 max-h-[calc(100dvh-5rem)] overflow-y-auto overscroll-contain rounded-b-2xl bg-white px-4 pb-4 pt-3 text-slate-900 shadow-xl shadow-slate-900/15">
            {!ready ? <p className="py-6 text-center text-[14px] text-slate-500">{[pricing, activity, flow, today, yesterday].find((item) => item.error)?.error || "正在读…"}</p>
              : <Today shop={today.data} before={yesterday.data} onSync={sync} onClose={() => setOpen(false)}>
                <Steps records={[pricing.data, activity.data, flow.data]} last={last} missed={missed} reasons={!mallId || today.data.stores.length < 2} onTemu={goTemu} />
              </Today>}
          </section>
        </>
      )}
    </>
  );
}

function Today({ shop, before, children, onSync, onClose }: { shop: any; before: any; children: ReactNode; onSync: () => void; onClose: () => void }) {
  // 存着的「今天」过了夜，引擎就当没读过。
  const fresh = shop.ready && shop.hasPeriod;
  const old = fresh && before.hasPeriod && before.day === shop.yesterday ? before.totals : null;
  const chart: Chart = {
    kind: "pairs", title: old ? "今天还没过完，昨天的是一整天" : "今天到现在", main: 0, legend: old ? ["今天到现在", "昨天全天"] : ["今天到现在"],
    rows: fresh ? METRICS.map(([key, name]) => { const values = [shop.totals[key], ...(old ? [old[key]] : [])]; return { name, values, texts: values.map(compact) }; }) : [],
  };
  return (
    <>
      <div className="flex items-center justify-between">
        <h2 className="text-[15px] font-semibold">今天的数据</h2>
        <div className="-mr-2 flex items-center text-[12px] text-slate-500">
          {fresh && <button type="button" aria-label="更新今天的数" title="会打开 Temu 商品流量页再读一次" onClick={onSync} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2 hover:text-slate-900">{clock(shop.syncedAt)} 读的<RefreshCw className="size-3.5" /></button>}
          <button type="button" aria-label="收起" onClick={onClose} className="grid size-9 place-items-center rounded-lg hover:text-slate-900"><X className="size-4" /></button>
        </div>
      </div>
      {fresh ? <div className="mt-1"><ChartView chart={chart} /></div> : (
        <div className="py-4 text-center">
          <p className="text-[14px] text-slate-600">今天还没读过店里的数。</p>
          <Button variant="primary" className="mt-3" onClick={onSync}>读今天的数</Button>
        </div>
      )}
      <div className="mt-3 border-t border-slate-200 pt-3">{children}</div>
    </>
  );
}

// 今天自动化：核价、报活动、流量加速今天各做了多少，蓝的是做成的，灰的是没做的，红的是失败的；没做的写原因。
function Steps({ records: [pricing, activity, flow], last, missed, reasons, onTemu }: { records: any[]; last: AutoRun | null; missed: number; reasons: boolean; onTemu: () => void }) {
  const [p, a, f] = [pricing.totals, activity.totals, flow.totals];
  const latest = (data: any) => (data.records as any[]).map((item) => item.at as string).filter(isToday).sort().pop() || "";
  const steps = [
    { name: "核价", tab: "pricing", at: latest(pricing), good: p.agree + p.reprice, other: p.reject + p.unconfirmed, failed: p.failed, text: words([["同意", p.agree], ["重报", p.reprice], ["拒绝", p.reject], ["等确认", p.unconfirmed]]) },
    { name: "报活动", tab: "activity", at: latest(activity), good: a.success, other: a.ineligible + a.unverified, failed: a.failed, text: words([["报上", a.success], ["不符合条件", a.ineligible], ["等确认", a.unverified]]) },
    { name: "流量加速", tab: "flow", at: latest(flow), good: f.success, other: f.blocked + f.unverified, failed: f.failed, text: words([["开了", f.success], ["价太低没开", f.blocked], ["等确认", f.unverified]]) },
  ];
  const total = (step: (typeof steps)[number]) => step.good + step.other + step.failed;
  const most = Math.max(1, ...steps.map(total));
  const shopStep = last?.results.find((item) => item.name === "店铺数据" && item.status === "fail");
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 text-[12px]">
        <h3 className="shrink-0 text-[13px] font-medium">今天自动化</h3>
        {last?.running ? <span className="flex min-w-0 items-center gap-1.5 text-blue-700"><Loader2 className="size-3.5 shrink-0 animate-spin" /><span className="truncate">{last.text || "正在跑…"}</span></span>
          : last?.broken ? <span className="text-red-600">中途停了，去 Temu 再跑一次</span>
            : missed ? <span className="text-red-600">{clock(last!.at)} 跑过，{missed} 步没成</span>
              : <span className="text-slate-500">{last ? `${clock(last.at)} 一键跑完` : "一键还没跑"}</span>}
      </div>
      <ul className="mt-1">
        {steps.map((step) => {
          // 跑了但没做的，把原因写出来；分店看时分不清是哪家的，不写。
          const result = reasons ? last?.results.find((item) => item.name === step.name) : undefined;
          const why = !total(step) || result?.status === "fail" ? result?.text : "";
          return (
            <li key={step.name}>
              <button type="button" onClick={() => openDashboard(step.tab)} title="去大页面看明细" className="flex w-full items-start gap-3 py-1.5 text-left text-[12px] hover:text-blue-700">
                <span className="w-16 shrink-0 text-[13px] text-slate-700">{step.name}</span>
                <span className="min-w-0 flex-1 leading-snug">
                  {total(step) > 0 && (
                    <span className="mb-1 mt-[5px] flex h-2 gap-0.5 overflow-hidden rounded-r-[4px]" style={{ width: `${(total(step) / most) * 100}%`, minWidth: 8 }}>
                      {([[step.good, COLOR.bar], [step.other, COLOR.quiet], [step.failed, "#dc2626"]] as Array<[number, string]>).map(([count, color]) => count > 0 && <i key={color} style={{ flex: count, background: color }} />)}
                    </span>
                  )}
                  {step.text}
                  {step.failed > 0 && <span className="text-red-600">{step.text && "，"}失败 {step.failed}</span>}
                  {why && <span className={result?.status === "fail" ? "text-red-600" : "text-slate-500"}>{total(step) > 0 && "，"}{why}</span>}
                  {!total(step) && !why && <span className="text-slate-500">{last?.running ? "还没轮到" : "今天没做"}</span>}
                </span>
                {step.at && <span className="shrink-0 tabular-nums text-slate-500">{clock(step.at)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {shopStep && <p className="mt-1 text-[12px] text-red-600">店铺数据没读成：{shopStep.text}</p>}
      <Button className="mt-2 w-full" onClick={onTemu}><ExternalLink className="size-4" />去 Temu 运营</Button>
      <p className="mt-1.5 text-center text-[12px] text-slate-500">打开 Temu 后台的「运营」菜单，在那里选做哪样</p>
    </>
  );
}
