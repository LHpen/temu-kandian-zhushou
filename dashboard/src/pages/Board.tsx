import { useEffect, useState, type ReactNode } from "react";
import { ArrowDown, ArrowRight, ArrowUp, Copy, RefreshCw } from "lucide-react";
import { startShopSync } from "../api";
import { COLOR, ChartCard, DailyColumns, compact, type Day } from "../charts";
import { PERIOD_NAME, ScopePicker, useScope, type Period } from "../scope";
import { Badge, Button, Card, Loading, PageTitle, Segmented, Thumb, cn, dateTime, useData, useToast, yuan } from "../ui";

export type Focus = "loss" | "noOrder" | "fall" | "limited" | "rise" | "sold";
export const SHOP_PERIOD: Record<Period, string> = { today: "today", yesterday: "yesterday", "7": "week", "30": "month" };
export const BEFORE: Record<Period, string> = { today: "", yesterday: "前一天", "7": "前 7 天", "30": "前 30 天" };
// 挑商品的线跟着时段变，说明里直接写出来。
export const FOCUS: Array<{ key: Focus; label: string; hint: (rule: any, period: Period) => string }> = [
  { key: "loss", label: "卖一件亏一件", hint: () => "最近成交的价减去成本，再扣掉退货，是亏的。退货按近 30 天算，是大概的数" },
  { key: "noOrder", label: "有点击没出单", hint: (rule, period) => `${PERIOD_NAME[period]}点击 ${rule.clickNoOrder} 次以上，一单没出` },
  { key: "fall", label: "曝光掉得多", hint: (rule, period) => `${BEFORE[period]}曝光 ${rule.fallPrevMin} 以上，${PERIOD_NAME[period]}掉了一半还多` },
  { key: "limited", label: "被限流", hint: () => "Temu 标了流量受限的商品" },
  { key: "rise", label: "涨得快", hint: (rule, period) => `${PERIOD_NAME[period]}曝光 ${rule.riseMin} 以上，比${BEFORE[period]}翻倍` },
  { key: "sold", label: "出单的", hint: (_, period) => `${PERIOD_NAME[period]}出过单的，按单数排` },
];
const monthDay = (day: string) => `${Number(day.slice(5, 7))} 月 ${Number(day.slice(8))} 日`;

const percent = (value: number) => `${(value * 100).toFixed(value && value < 0.1 ? 1 : 0)}%`;
const rate = (part: number, whole: number) => (whole ? percent(part / whole) : "—");

export function Board() {
  const toast = useToast();
  const { period, mallId } = useScope();
  const [refresh, setRefresh] = useState(0);
  const [trendOf, setTrendOf] = useState<"orders" | "exposure">("orders");
  const shop = useData<any>("shop.summary", { mallId, period: SHOP_PERIOD[period] }, [refresh]);
  const overview = useData<any>("overview", { range: "30" }, [refresh]);
  const afterSales = useData<any>("afterSales.summary", { range: period, mallId }, [refresh]);

  // 去 Temu 同步完切回来，看板自己换成新数。
  useEffect(() => {
    const onShow = () => { if (document.visibilityState === "visible") setRefresh((value) => value + 1); };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, []);

  const error = shop.error || overview.error || afterSales.error;
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!shop.data || !overview.data || !afterSales.data) return <Loading />;

  const sync = () => startShopSync().catch((err) => toast(String(err?.message || err), "error"));
  if (!shop.data.ready) {
    return (
      <div>
        <PageTitle title="数据看板" />
        <Guide rulesReady={overview.data.rulesReady.pricing} costs={overview.data.costs} onSync={sync} />
      </div>
    );
  }

  const { totals, changes, stores, day, syncedAt, focus, trend, rule, hasPeriod, yesterday } = shop.data;
  const missing = overview.data.costs.missingPrice + overview.data.costs.missingWeight;
  const pending = afterSales.data.totals.pending;
  const todos = [
    pending > 0 && { tab: "afterSales", text: `${pending} 单售后等你处理` },
    missing > 0 && { tab: "costs", text: `${missing} 个商品没填成本，不会自动核价` },
  ].filter(Boolean) as Array<{ tab: string; text: string }>;
  // 数是哪天的要说清楚：今天的可能是昨天读的，昨天的 Temu 上午才出。
  const note = !hasPeriod ? null
    : period === "today" ? null
      : period === "yesterday" ? (day === yesterday ? null : "昨天的数 Temu 上午才出，晚点再更新")
        : Date.now() - Date.parse(syncedAt) > 36 * 3600 * 1000 ? "有点旧了，更新一下" : null;
  const when = !day ? PERIOD_NAME[period] : period === "today" || period === "yesterday" ? `${monthDay(day)}的数` : `${PERIOD_NAME[period]}的数，算到 ${monthDay(day)}`;
  const trendDays: Day[] = trend;
  const trendName = trendOf === "orders" ? "出单" : "曝光";

  return (
    <div>
      <PageTitle
        title="数据看板"
        hint={hasPeriod
          ? <>{when}。<span className={cn(note && "text-amber-700")}>{dateTime(syncedAt)} 同步{note && `，${note}`}</span></>
          : `还没读过${PERIOD_NAME[period]}的数，点「更新数据」`}
        right={(
          <>
            <ScopePicker stores={stores} />
            <Button onClick={sync} title="会打开 Temu 商品流量页，自动读完存过来"><RefreshCw className="size-4" />更新数据</Button>
          </>
        )}
      />

      {todos.length > 0 && (
        <div className="-mt-2 mb-5 flex flex-wrap gap-x-6 gap-y-1 text-[14px]">
          {todos.map((item) => <a key={item.tab} href={`#${item.tab}`} className="inline-flex items-center gap-1 text-amber-700 hover:text-amber-900">{item.text}<ArrowRight className="size-3.5" /></a>)}
        </div>
      )}

      {hasPeriod && (
        <>
          <Card className="mb-5 grid grid-cols-2 gap-y-6 px-2 py-6 lg:grid-cols-4 lg:divide-x lg:divide-slate-100">
            <Figure label="曝光" value={totals.exposure} change={changes.exposure} before={BEFORE[period]} sub={`${shop.data.exposedTotal} 个商品有曝光`} />
            <Figure label="点击" value={totals.clicks} change={changes.clicks} before={BEFORE[period]} sub={`点击率 ${rate(totals.clicks, totals.exposure)}`} />
            <Figure label="加购人数" value={totals.carts} change={changes.carts} before={BEFORE[period]} sub={`点击里 ${rate(totals.carts, totals.clicks)} 加购`} />
            <Figure label="出单" value={totals.orders} change={changes.orders} before={BEFORE[period]} sub={`点击里 ${rate(totals.orders, totals.clicks)} 成交`} />
          </Card>
          <FocusCard key={`${mallId}:${period}`} focus={focus} rule={rule} period={period} showStore={stores.length > 1 && !mallId} toast={toast} />
        </>
      )}

      <ChartCard
        className="mt-5"
        title="每天走势"
        hint="最近 30 天，不跟上面的时段走"
        right={<Segmented value={trendOf} onChange={setTrendOf} options={[["orders", "出单"], ["exposure", "曝光"]]} />}
        table={{ head: ["日期", "曝光", "点击", "加购", "出单"], rows: [...trendDays].reverse().map((item) => item.synced ? [item.day, ...["exposure", "clicks", "carts", "orders"].map((name) => Number(item[name]))] : [item.day, "没同步", "", "", ""]) }}
        empty={trendDays.filter((item) => item.synced).length < 2 && <>每天同步一次，这里就会连成走势。<br />用「一键自动运营」会顺带同步。</>}
      >
        <DailyColumns days={trendDays} series={[{ key: trendOf, label: trendName, color: COLOR.bar }]} unit={trendOf === "orders" ? " 单" : ""} label={`每天${trendName}柱状图`} height={210} />
      </ChartCard>
    </div>
  );
}

// 涨跌只用箭头和颜色提示：涨绿、跌红；没有可比的数就不写。
export function Change({ value, before }: { value: number | null; before: string }) {
  if (value == null) return null;
  const text = `${Math.abs(Math.round(value * 100))}%`;
  if (Math.round(value * 100) === 0) return <span className="text-[13px] text-slate-500">持平</span>;
  return (
    <span title={`和${before}比`} className={cn("inline-flex items-center gap-0.5 text-[13px] font-medium", value > 0 ? "text-emerald-700" : "text-red-600")}>
      {value > 0 ? <ArrowUp className="size-3.5" aria-label="涨" /> : <ArrowDown className="size-3.5" aria-label="跌" />}{text}
    </span>
  );
}

function Figure({ label, value, change, before, sub }: { label: string; value: number; change: number | null; before: string; sub: string }) {
  return (
    <div className="px-5">
      <div className="text-[14px] text-slate-500">{label}</div>
      <div className="mt-1.5 flex items-baseline gap-2">
        <span className="text-[30px] font-semibold leading-none tracking-tight text-slate-900">{compact(value)}</span>
        <Change value={change} before={before} />
      </div>
      <div className="mt-2 text-[13px] text-slate-500">{sub}</div>
    </div>
  );
}

// 该管的商品：一类一个页签，每行说清楚数和该看什么。
function FocusCard({ focus, rule, period, showStore, toast }: { focus: Record<Focus, { total: number; rows: any[] }>; rule: any; period: Period; showStore: boolean; toast: (text: string, kind?: any) => void }) {
  const [picked, setPicked] = useState<Focus | null>(null);
  const [all, setAll] = useState(false);
  const tabs = FOCUS.filter((item) => focus[item.key].total > 0);
  const active = tabs.find((item) => item.key === picked) || tabs[0];
  if (!active) {
    return <Card className="p-6 text-[14px] text-slate-500"><h2 className="mb-1 text-[16px] font-semibold text-slate-900">该管的商品</h2>这个时段没有要特别管的商品。</Card>;
  }
  const list = focus[active.key];
  const rows = all ? list.rows : list.rows.slice(0, 6);
  const copy = (id: string) => navigator.clipboard.writeText(id).then(() => toast("商品编号复制好了，去 Temu 搜"), () => toast("没复制成", "error"));
  return (
    <Card>
      <div className="px-5 pt-5">
        <h2 className="text-[16px] font-semibold text-slate-900">该管的商品</h2>
        <div className="mt-3 flex flex-wrap gap-x-6 border-b border-slate-100" role="tablist">
          {tabs.map((item) => (
            <button key={item.key} type="button" role="tab" aria-selected={item.key === active.key} onClick={() => { setPicked(item.key); setAll(false); }}
              className={cn("-mb-px border-b-2 pb-2.5 text-[14px] transition", item.key === active.key ? "border-blue-600 font-medium text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800")}>
              {item.label}<span className={cn("ml-1.5 tabular-nums", item.key === active.key ? "text-blue-600" : "text-slate-400")}>{focus[item.key].total}</span>
            </button>
          ))}
        </div>
        <p className="pt-3 text-[13px] text-slate-500">{active.hint(rule, period)}</p>
      </div>
      <ul className="px-5 pb-2">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-slate-100 py-3 last:border-0">
            <Thumb src={row.imageUrl} />
            <div className="min-w-0 flex-1 basis-60">
              <div className="truncate text-[14px] text-slate-900" title={row.name}>{row.name}</div>
              <div className="mt-0.5 flex items-center gap-2 text-[12px] text-slate-500">
                {showStore && <span>{row.storeName}</span>}
                {row.listedDays != null && <span>上架 {row.listedDays} 天</span>}
                <button type="button" title="复制商品编号，去 Temu 搜" onClick={() => copy(row.productId)} className="inline-flex items-center gap-1 hover:text-slate-800">{row.productId}<Copy className="size-3" /></button>
              </div>
            </div>
            <Numbers kind={active.key} row={row} period={period} />
            <div className="w-full text-[13px] text-slate-600 sm:w-56">
              {active.key === "sold" && row.missingCost
                ? <a href="#costs" className="text-blue-600 hover:underline">没填进价，去填</a>
                : row.advice || <Badge tone="slate">按{row.profitFrom}算{row.returnLoss > 0 && "，扣了退货"}</Badge>}
            </div>
          </li>
        ))}
      </ul>
      {list.total > rows.length && !all && (
        <button type="button" onClick={() => setAll(true)} className="flex w-full items-center justify-center gap-1 border-t border-slate-100 py-3 text-[13px] text-slate-500 hover:text-slate-900">
          再看 {list.rows.length - rows.length} 个<ArrowRight className="size-3.5" />
        </button>
      )}
      {all && list.total > list.rows.length && <p className="border-t border-slate-100 py-3 text-center text-[13px] text-slate-500">一共 {list.total} 个，这里列最要紧的 {list.rows.length} 个</p>}
    </Card>
  );
}

function Numbers({ kind, row, period }: { kind: Focus; row: any; period: Period }) {
  const cells: Array<[string, ReactNode]> = kind === "noOrder"
    ? [["点击", row.clicks], ["加购", row.carts], ["出单", 0]]
    : kind === "fall" || kind === "rise"
      ? [[BEFORE[period], compact(row.prevExposure ?? 0)], [PERIOD_NAME[period], compact(row.exposure)], ["", <Change key="c" value={row.expRel} before={BEFORE[period]} />]]
      : kind === "limited"
        ? [["曝光", compact(row.exposure)], ["点击", row.clicks], ["出单", row.orders]]
        : kind === "loss"
          ? [["每件亏", <span key="p" className="text-red-600">{yuan(-row.profit)}</span>], ["退货占", row.returnLoss ? yuan(row.returnLoss) : "—"], ["出单", row.orders]]
        : [["出单", row.orders], ["点击", row.clicks], ["每件赚", row.profit == null ? "—" : <span key="p" className={cn(row.profit < 0 && "text-red-600")}>{yuan(row.profit)}</span>]];
  return (
    <dl className="grid w-60 shrink-0 grid-cols-3 gap-3">
      {cells.map(([name, value], index) => (
        <div key={index} className="flex flex-col justify-center">
          {name && <dt className="text-[12px] text-slate-500">{name}</dt>}
          <dd className="text-[14px] font-medium tabular-nums text-slate-900">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

// 新用户：同步店铺数据不用先填成本，第一步就能看到自己的店。
function Guide({ rulesReady, costs, onSync }: { rulesReady: boolean; costs: { total: number; missingPrice: number; missingWeight: number }; onSync: () => void }) {
  const filled = costs.total > 0 && costs.missingPrice + costs.missingWeight === 0;
  const steps = [
    { done: false, title: "读店铺数据", text: "会打开 Temu 商品流量页，自动把曝光、点击、出单读过来。先在这个浏览器里登录好 Temu。", action: "开始读", run: onSync },
    { done: rulesReady, title: "设规则", text: "填每件至少赚多少、运费怎么算，自动核价、报活动按它来。", action: "去设置", run: () => { location.hash = "rules"; } },
    { done: filled, title: "填进价", text: "出过单、要核价的商品会自动列出来，填上进价就能看每件赚多少。", action: "去填进价", run: () => { location.hash = "costs"; } },
  ];
  return (
    <Card className="p-6">
      <h2 className="text-[17px] font-semibold text-slate-900">先把你店里的数据读过来</h2>
      <p className="mt-1 text-[14px] text-slate-500">读完就能看到哪些商品有点击没出单、哪些曝光掉了、哪些在出单。只读，不会改你店里的东西。</p>
      <ol className="mt-5 grid gap-4 md:grid-cols-3">
        {steps.map((step, index) => (
          <li key={step.title} className={cn("flex flex-col rounded-2xl p-5", index === 0 ? "bg-blue-50 ring-1 ring-blue-200" : "bg-slate-50")}>
            <div className={cn("grid size-8 place-items-center rounded-full text-[14px] font-semibold", step.done ? "bg-emerald-100 text-emerald-700" : index === 0 ? "bg-blue-600 text-white" : "bg-slate-200 text-slate-600")}>{step.done ? "✓" : index + 1}</div>
            <div className="mt-3 text-[15px] font-medium text-slate-900">{step.title}</div>
            <p className="mt-1 flex-1 text-[13px] leading-relaxed text-slate-600">{step.text}</p>
            {!step.done && <Button className="mt-4 w-fit" variant={index === 0 ? "primary" : "default"} onClick={step.run}>{step.action}</Button>}
          </li>
        ))}
      </ol>
    </Card>
  );
}
