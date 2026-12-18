import { useEffect, useState, type ReactNode } from "react";
import { ListChecks } from "lucide-react";
import { COLOR, ChartCard, RankBars } from "../charts";
import { PERIOD_NAME, ScopePicker, useScope } from "../scope";
import { Badge, Card, Empty, Loading, PageTitle, Thumb, cn, dateTime, useData, yuan, type Tone } from "../ui";

// 做过的记录：一条时间线，按类挑；平时不用看，出了事来查。
const currencyName = (code = "") => ({ USD: "美元", CNY: "元", EUR: "欧元", GBP: "英镑", CAD: "加元", AUD: "澳元", JPY: "日元", MXN: "墨西哥比索" } as Record<string, string>)[code] || code;

type Kind = "pricing" | "activity" | "flow" | "afterSales";
export const RECORD_KINDS: Array<[Kind, string]> = [["pricing", "核价"], ["activity", "报活动"], ["flow", "流量加速"], ["afterSales", "售后"]];
const FIRST = 20;
type Line = { key: string; at: string; kind: string; imageUrl?: string; title: string; sub: string; badge: [string, Tone]; note: string; bad?: boolean };

const RESULT: Record<string, [string, Tone]> = {
  success: ["成功", "green"], unverified: ["Temu 没确认", "amber"], failed: ["失败", "red"],
  ineligible: ["不符合条件", "slate"], blocked: ["价太低没开", "slate"],
};
const EMPTY: Record<Kind, string> = {
  pricing: "去 Temu 卖家后台点「运营 → 一键核价」。没填进价的商品会跳过。",
  activity: "先在「规则设置 → 报活动」填好，再去 Temu 点「运营 → 报活动」。",
  flow: "先在「规则设置 → 流量加速」填每件至少赚多少，再去 Temu 点「运营 → 流量加速」。",
  afterSales: "去 Temu 卖家后台点「运营 → 同步售后」，会读近 90 天的。",
};

function toLines(kind: Kind, data: any): Line[] {
  if (kind === "pricing") return data.records.map((r: any) => {
    const badge: [string, Tone] = r.outcome === "failed" ? ["没提交成", "red"] : r.action === "agree" ? ["同意", "green"] : r.action === "reprice" ? ["重报", "slate"] : ["拒绝", "slate"];
    const note = r.action === "agree" ? `核价 ${yuan(r.reviewPrice)}，每件赚 ${yuan(r.profit)}`
      : r.action === "reprice" ? `核价 ${yuan(r.reviewPrice)} 太低，重报 ${yuan(r.declaredPrice)}`
      : `核价 ${yuan(r.reviewPrice)}${r.reviewProfit < 0 ? `，按这个价每件亏 ${yuan(-r.reviewProfit)}` : " 太低"}`;
    return { key: `p${r.id}`, at: r.at, kind: "核价", imageUrl: r.imageUrl, title: r.productName, sub: r.storeName, badge, note, bad: r.outcome === "failed" };
  });
  if (kind === "activity") return data.records.map((r: any) => ({
    key: `a${r.id}`, at: r.at, kind: "报活动", imageUrl: r.imageUrl, title: r.productName, sub: r.activityName, badge: RESULT[r.outcome] || ["—", "slate"], bad: r.outcome === "failed" || r.outcome === "unverified",
    note: r.outcome === "success" || r.outcome === "unverified" ? `报名价 ${yuan(r.price)}，每件赚 ${yuan(r.profit)}` : r.error || "",
  }));
  if (kind === "flow") return data.records.map((r: any) => ({
    key: `f${r.id}`, at: r.at, kind: "流量加速", imageUrl: r.imageUrl, title: r.productName, sub: r.siteName, badge: RESULT[r.outcome] || ["—", "slate"], bad: r.outcome === "failed" || r.outcome === "unverified",
    note: r.outcome === "blocked" ? r.error || "" : `加速价 ${yuan(r.tier)}，每件赚 ${yuan(r.profit)}`,
  }));
  const status: Record<string, [string, Tone]> = { pending: ["待处理", "amber"], refunded: ["已退款", "green"], closed: ["已关闭", "slate"] };
  // 还挂着的排最前，不分时段都列出来。
  const waiting = new Set(data.pendingRecords.map((r: any) => `${r.mallId}:${r.id}`));
  return [...data.pendingRecords, ...data.records.filter((r: any) => !waiting.has(`${r.mallId}:${r.id}`))].map((r: any) => ({
    key: `s${r.mallId}:${r.id}`, at: r.appliedAt, kind: "售后", imageUrl: r.imageUrl, title: r.productName, sub: [r.skuText, r.siteName].filter(Boolean).join(" · "),
    badge: status[r.status] || [r.statusText || "—", "slate"],
    note: [r.reason, r.amountRead ? `退 ${r.refundAmount} ${currencyName(r.currency)}` : ""].filter(Boolean).join("，"),
  }));
}

const join = (parts: Array<string | false | 0 | undefined>) => parts.filter(Boolean).join("，");
// 每一类一句话：做成几个、每件赚多少、没成几个。
const SUMMARY: Record<Kind, (totals: any) => string> = {
  pricing: (t) => join([t.agree > 0 && `同意 ${t.agree} 张，平均每件赚 ${yuan(t.avgProfit)}`, t.reprice > 0 && `重报 ${t.reprice} 张`, t.reject > 0 && `拒绝 ${t.reject} 张`, t.failed > 0 && `没提交成 ${t.failed} 张`]),
  activity: (t) => join([t.success > 0 && `报上 ${t.success} 个，平均每件赚 ${yuan(t.avgProfit)}`, t.ineligible > 0 && `不符合条件 ${t.ineligible} 个`, t.unverified > 0 && `Temu 没确认 ${t.unverified} 个，去活动页看一眼`, t.failed > 0 && `失败 ${t.failed} 个`]),
  flow: (t) => join([t.success > 0 && `开了 ${t.success} 个，平均每件赚 ${yuan(t.avgProfit)}`, t.blocked > 0 && `价太低没开 ${t.blocked} 个`, t.unverified > 0 && `Temu 没确认 ${t.unverified} 个`, t.failed > 0 && `失败 ${t.failed} 个`]),
  afterSales: (t) => join([t.items > 0 && `新售后 ${t.items} 件`, t.pending > 0 && `${t.pending} 单等你处理`, t.refunded > 0 && `已退款 ${t.refunded} 单`, Boolean(t.currency) && `退了 ${t.refundAmount} ${currencyName(t.currency)}`, t.amountMissing > 0 && `${t.amountMissing} 单金额还没读到`]),
};

const readKind = () => { const value = location.hash.slice(1); return RECORD_KINDS.some(([key]) => key === value) ? value as Kind : null; };

export function Records() {
  const { period, mallId } = useScope();
  const [kind, setKind] = useState<Kind | null>(readKind);
  const [bad, setBad] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const onHash = () => { setKind(readKind()); setBad(false); setAll(false); };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const body = { range: period, mallId };
  const read = {
    pricing: useData<any>("records.pricing", body), activity: useData<any>("records.activity", body),
    flow: useData<any>("records.flow", body), afterSales: useData<any>("afterSales.summary", body),
  };
  const parts = Object.values(read);
  const error = parts.find((part) => part.error)?.error;
  const ready = parts.every((part) => part.data);
  const stores = [...new Map(parts.flatMap((part) => part.data?.stores || []).map((store: any) => [store.mallId, store])).values()] as any[];
  const head = <PageTitle title="做过的记录" hint="插件在 Temu 上做过什么、读到的售后。想查哪一次再来看。" right={<ScopePicker stores={stores} />} />;
  if (error) return <div>{head}<p className="text-sm text-red-600">{error}</p></div>;
  if (!ready) return <div>{head}<Loading /></div>;

  const kinds = kind ? [kind] : RECORD_KINDS.map(([key]) => key);
  const lines = kinds.flatMap((key) => toLines(key, read[key].data));
  if (!kind) lines.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const badCount = lines.filter((line) => line.bad).length;
  const listed = bad && badCount ? lines.filter((line) => line.bad) : lines;
  const shown = all ? listed : listed.slice(0, FIRST);
  const sales = read.afterSales.data;
  return (
    <div>
      {head}
      <div className="mb-5 flex flex-wrap gap-2" role="group" aria-label="看哪一类">
        {[["records", "全部"], ...RECORD_KINDS].map(([key, label]) => {
          const on = key === (kind || "records");
          return <a key={key} href={`#${key}`} aria-current={on ? "true" : undefined} className={cn("inline-flex h-9 items-center rounded-full border px-4 text-[14px] transition", on ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900")}>{label}</a>;
        })}
      </div>
      {!lines.length ? (
        <Card><Empty icon={<ListChecks className="size-7" />} title={`${PERIOD_NAME[period]}没有记录`}>{kind ? EMPTY[kind] : "去 Temu 卖家后台点「运营」，做过的都会记在这里。"}</Empty></Card>
      ) : (
        <>
          <Card className="mb-5 px-5 py-4">
            <dl className="flex flex-col gap-2 text-[14px]">
              {kinds.map((key) => {
                const text = SUMMARY[key](read[key].data.totals);
                return <Row key={key} label={RECORD_KINDS.find(([name]) => name === key)![1]}>{text || <span className="text-slate-500">{PERIOD_NAME[period]}没有</span>}</Row>;
              })}
            </dl>
          </Card>
          {kind === "afterSales" && sales.records.length > 0 && (
            <div className="mb-5 grid gap-5 lg:grid-cols-2">
              <ChartCard title="退得多的商品" table={{ head: ["商品", "最多的原因", "件数"], rows: sales.byProduct.slice(0, 20).map((item: any) => [item.productName, item.topReason || "—", item.count]) }}>
                <RankBars thumbs color={COLOR.bar} rows={sales.byProduct.slice(0, 5).map((item: any) => ({
                  key: item.productName, name: item.productName, value: item.count, imageUrl: item.imageUrl, text: `${item.count} 件${item.topReason ? `，多因${item.topReason}` : ""}`,
                }))} />
              </ChartCard>
              <ChartCard title="买家为什么退" table={{ head: ["原因", "件数", "占比"], rows: sales.byReason.map((item: any) => [item.name, item.count, `${item.share}%`]) }}>
                <RankBars color={COLOR.bar} rows={sales.byReason.slice(0, 5).map((item: any) => ({ key: item.name, name: item.name, value: item.count, text: `${item.count} 件，占 ${item.share}%` }))} />
              </ChartCard>
            </div>
          )}
          <Card>
            {badCount > 0 && (
              <label className="flex cursor-pointer items-center gap-2 border-b border-slate-100 px-5 py-3 text-[14px] text-slate-600">
                <input type="checkbox" className="size-4 accent-blue-600" checked={bad} onChange={(event) => { setBad(event.target.checked); setAll(false); }} />只看没做成的 {badCount} 条
              </label>
            )}
            <ul className="divide-y divide-slate-100">
              {shown.map((line) => (
                <li key={line.key} className="grid grid-cols-[1fr_auto] items-center gap-6 px-5 py-3">
                  <div className="flex min-w-0 items-center gap-3.5">
                    <Thumb src={line.imageUrl} />
                    <div className="min-w-0">
                      <div className="line-clamp-1 text-[14px] text-slate-900" title={line.title}>{line.title}</div>
                      <div className="mt-0.5 line-clamp-1 text-[12px] text-slate-500">{[dateTime(line.at), !kind && line.kind, line.sub].filter(Boolean).join(" · ")}</div>
                    </div>
                  </div>
                  <div className="flex max-w-sm items-center gap-3 text-right">
                    {line.note && <span className="line-clamp-2 text-[13px] text-slate-600">{line.note}</span>}
                    <Badge tone={line.badge[1]}>{line.badge[0]}</Badge>
                  </div>
                </li>
              ))}
            </ul>
            {listed.length > shown.length && <button type="button" onClick={() => setAll(true)} className="w-full border-t border-slate-100 py-3 text-[13px] text-slate-500 hover:text-slate-900">再看 {listed.length - shown.length} 条</button>}
            {all && kinds.some((key) => read[key].data.records.length >= 300) && <p className="border-t border-slate-100 py-3 text-center text-[13px] text-slate-500">每一类只列最近 300 条，上面的数是全部的</p>}
          </Card>
        </>
      )}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex gap-4"><dt className="w-16 shrink-0 text-slate-500">{label}</dt><dd className="min-w-0 text-slate-800">{children}</dd></div>;
}
