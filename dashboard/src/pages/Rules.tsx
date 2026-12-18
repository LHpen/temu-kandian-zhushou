import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import { call } from "../api";
import { Card, Field, Loading, PageTitle, SaveBar, Segmented, Select, cn, useData, useToast, yuan } from "../ui";

type CostItem = { name: string; kind: "fixed" | "percent" | "per_kg"; value: string };
type Form = {
  pricing: { minProfit: string; maxRetries: string; costItems: CostItem[]; siteFreight: Record<string, string> };
  activity: { mode: "profit" | "discount"; minProfit: string; maxDiscount: string; raiseToFloor: boolean; newDays: string };
  flow: { level: string; days: string; autoRenew: boolean; minProfit: string; newDays: string };
};

type Section = "pricing" | "activity" | "flow";

const KIND_UNIT = { fixed: "元/件", percent: "% 进价", per_kg: "元/公斤" } as const;

function toForm(data: any): Form {
  const pricing = data.pricing;
  const items: CostItem[] = pricing.configured
    ? pricing.costItems.map((item: any) => ({ name: item.name, kind: item.kind, value: String(item.value) }))
    : [{ name: "包装费", kind: "fixed", value: "1" }, { name: "头程运费", kind: "per_kg", value: "" }];
  return {
    pricing: {
      minProfit: pricing.configured ? String(pricing.minProfit) : "",
      maxRetries: String(pricing.maxRetries || 3),
      costItems: items,
      siteFreight: Object.fromEntries((pricing.siteFreight || []).map((site: any) => [site.siteId, String(site.perKg)])),
    },
    activity: {
      mode: data.activity.mode,
      minProfit: data.activity.configured ? String(data.activity.minProfit) : "",
      maxDiscount: data.activity.configured && data.activity.mode === "discount" ? String(data.activity.maxDiscount) : "",
      raiseToFloor: data.activity.raiseToFloor,
      newDays: data.activity.newDays ? String(data.activity.newDays) : "",
    },
    flow: {
      level: String(data.flow.level || 1),
      days: String(data.flow.days || 7),
      autoRenew: data.flow.autoRenew,
      newDays: data.flow.newDays ? String(data.flow.newDays) : "",
      minProfit: data.flow.configured ? String(data.flow.minProfit) : "",
    },
  };
}

export function Rules() {
  const { data, error, reload } = useData<any>("rules.get", {});
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [showSites, setShowSites] = useState(false);
  const [tab, setTab] = useState<Section>("pricing");
  const toast = useToast();
  const initial = useMemo(() => (data ? toForm(data) : null), [data]);
  useEffect(() => { if (initial) setForm(initial); }, [initial]);
  if (error) return <p className="text-sm text-red-600">{error}</p>;
  if (!data || !form || !initial) return <Loading />;

  const firstTime = !data.pricing.configured;
  const dirty = firstTime || JSON.stringify(form) !== JSON.stringify(initial);
  const set = <K extends keyof Form>(key: K, patch: Partial<Form[K]>) => setForm((current) => current && ({ ...current, [key]: { ...current[key], ...patch } }));
  const setItem = (index: number, patch: Partial<CostItem>) => set("pricing", { costItems: form.pricing.costItems.map((item, i) => (i === index ? { ...item, ...patch } : item)) });
  const minProfit = Number(form.pricing.minProfit) || 0;

  // 没有开关：关键的数填了就执行，没填就跳过。
  const activityFilled = (form.activity.mode === "profit" ? form.activity.minProfit : form.activity.maxDiscount) !== "";
  const flowFilled = form.flow.minProfit !== "";
  const tabs: Array<{ key: Section; label: string; filled?: boolean }> = [
    { key: "pricing", label: "成本和核价" },
    { key: "activity", label: "报活动", filled: activityFilled },
    { key: "flow", label: "流量加速", filled: flowFilled },
  ];

  async function save() {
    if (!form) return;
    setSaving(true);
    try {
      await call("rules.save", {
        pricing: {
          minProfit: form.pricing.minProfit,
          maxRetries: form.pricing.maxRetries,
          costItems: form.pricing.costItems.filter((item) => item.name || item.value),
          siteFreight: data.knownSites
            .filter((site: any) => form.pricing.siteFreight[site.siteId] !== undefined && form.pricing.siteFreight[site.siteId] !== "")
            .map((site: any) => ({ siteId: site.siteId, siteName: site.siteName, perKg: form.pricing.siteFreight[site.siteId] })),
        },
        activity: activityFilled ? {
          mode: form.activity.mode,
          minProfit: form.activity.minProfit,
          maxDiscount: form.activity.maxDiscount,
          raiseToFloor: form.activity.raiseToFloor,
          newDays: form.activity.newDays,
        } : null,
        flow: flowFilled ? {
          level: form.flow.level,
          days: form.flow.days,
          autoRenew: form.flow.autoRenew,
          newDays: form.flow.newDays,
          minProfit: form.flow.minProfit,
        } : null,
      });
      toast("规则已保存，下次在 Temu 点按钮就按新规则算");
      reload();
    } catch (err: any) {
      toast(err.message, "error");
      // 填错的地方可能在别的页签里，带过去。
      setTab(/流量加速|加速/.test(err.message) ? "flow" : /报活动/.test(err.message) ? "activity" : "pricing");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <PageTitle title="规则设置" hint={firstTime ? "只要填两项：每件至少赚多少、头程运费。其他用默认就行。" : "核价、报活动、流量加速都按这里算。"} />

      <Card>
        <div className="flex gap-x-7 border-b border-slate-100 px-6 pt-4" role="tablist">
          {tabs.map((item) => (
            <button key={item.key} type="button" role="tab" aria-selected={tab === item.key} onClick={() => setTab(item.key)}
              className={cn("-mb-px flex items-center gap-1.5 border-b-2 pb-3 text-[15px] transition", tab === item.key ? "border-blue-600 font-medium text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800")}>
              {item.label}
              {item.filled === false && <span className="rounded-full bg-slate-100 px-1.5 text-[12px] font-normal text-slate-500">没填</span>}
            </button>
          ))}
        </div>

        {tab === "pricing" && (
        <div className="grid gap-x-8 gap-y-5 p-6 lg:grid-cols-[1fr_17rem]">
        <div>
          <Line label="每件至少赚">
            <Field className="w-32" type="number" min={0} step="0.1" prefix="¥" placeholder="要填" warn={!form.pricing.minProfit}
              value={form.pricing.minProfit} onChange={(event) => set("pricing", { minProfit: event.target.value })} />
          </Line>
          <div className="mt-4 flex flex-wrap items-start gap-x-3 gap-y-2 border-t border-slate-100 pt-4">
            <span className="flex h-10 w-28 shrink-0 items-center text-[14px] text-slate-500">进价外的成本</span>
            <div className="flex flex-col gap-2">
              {form.pricing.costItems.map((item, index) => (
                <div key={index} className="flex items-center gap-2">
                  <Field className="w-32" aria-label="成本名字" placeholder="如快递费" value={item.name} onChange={(event) => setItem(index, { name: event.target.value })} />
                  <Field className="w-24" aria-label={`${item.name || "这项"}多少`} type="number" min={0} step="0.01" placeholder={item.kind === "per_kg" ? "要填" : "0"} value={item.value}
                    warn={item.kind === "per_kg" && !item.value} onChange={(event) => setItem(index, { value: event.target.value })} />
                  <Select className="w-28" aria-label={`${item.name || "这项"}怎么算`} value={item.kind} onChange={(event) => setItem(index, { kind: event.target.value as CostItem["kind"] })}>
                    {Object.entries(KIND_UNIT).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </Select>
                  <button type="button" title="删掉这项" aria-label={`删掉${item.name || "这项"}`} className="grid size-8 place-items-center rounded-lg text-slate-400 transition hover:bg-red-50 hover:text-red-500"
                    onClick={() => set("pricing", { costItems: form.pricing.costItems.filter((_, i) => i !== index) })}>
                    <X className="size-4" />
                  </button>
                </div>
              ))}
              <div className="flex flex-wrap items-center gap-x-5 text-[14px]">
                {form.pricing.costItems.length < 12 && (
                  <button type="button" className="inline-flex h-8 items-center gap-1 text-blue-600 hover:text-blue-700"
                    onClick={() => set("pricing", { costItems: [...form.pricing.costItems, { name: "", kind: "fixed", value: "" }] })}>
                    <Plus className="size-4" />加一项
                  </button>
                )}
                {data.knownSites.length > 0 && (
                  <button type="button" aria-expanded={showSites} onClick={() => setShowSites(!showSites)} className="inline-flex h-8 items-center gap-1 text-slate-500 hover:text-slate-800">
                    各站点头程运费不一样<ChevronDown className={cn("size-4 transition", showSites && "rotate-180")} />
                  </button>
                )}
              </div>
              {showSites && (
                <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
                  {data.knownSites.map((site: any) => (
                    <div key={site.siteId} className="flex items-center gap-2 text-[14px]" title={site.pendingCount > 0 ? `${site.pendingCount} 张待核` : undefined}>
                      <span className="w-16 truncate text-slate-600">{site.siteName}</span>
                      <Field className="w-36" aria-label={`${site.siteName}头程运费`} type="number" min={0} step="0.1" suffix="元/公斤" placeholder="同上"
                        value={form.pricing.siteFreight[site.siteId] ?? ""}
                        onChange={(event) => set("pricing", { siteFreight: { ...form.pricing.siteFreight, [site.siteId]: event.target.value } })} />
                    </div>
                  ))}
                  <p className="text-[12px] text-slate-500 sm:col-span-2">空着的用上面的头程运费。站点是上次核价时读到的。</p>
                </div>
              )}
            </div>
          </div>
          <div className="mt-4 border-t border-slate-100 pt-4">
            <Line label="不够赚时">
              <span className="text-[14px] text-slate-600">最多重报</span>
              <Field className="w-24" aria-label="最多重报几次" type="number" min={1} max={10} suffix="次" value={form.pricing.maxRetries}
                onChange={(event) => set("pricing", { maxRetries: event.target.value })} />
              <span className="text-[14px] text-slate-600">，还不够就拒绝</span>
            </Line>
          </div>
        </div>
        <Receipt items={form.pricing.costItems} minProfit={minProfit} />
        </div>
        )}

        {tab === "activity" && (
        <Panel filled={activityFilled} desc="自动把够赚的商品报上活动，报名价不低于保底价。" emptyText="保底价还没填，不会报活动。">
          <Line label="保底价">
            <Segmented value={form.activity.mode} onChange={(mode) => set("activity", { mode })} options={[["profit", "按利润"], ["discount", "按折扣"]]} />
            {form.activity.mode === "profit" ? (
              <>
                <span className="text-[14px] text-slate-600">每件至少赚</span>
                <Field className="w-28" type="number" min={0} step="0.1" prefix="¥" placeholder="没填不报"
                  value={form.activity.minProfit} onChange={(event) => set("activity", { minProfit: event.target.value })} />
              </>
            ) : (
              <>
                <span className="text-[14px] text-slate-600">日常价最多打</span>
                <Field className="w-24" type="number" min={1} max={9.9} step="0.1" suffix="折" placeholder="没填" value={form.activity.maxDiscount}
                  onChange={(event) => set("activity", { maxDiscount: event.target.value })} />
              </>
            )}
          </Line>
          <Line label="活动价不够时">
            <Segmented value={form.activity.raiseToFloor ? "raise" : "skip"} onChange={(value) => set("activity", { raiseToFloor: value === "raise" })}
              options={[["raise", "按保底价报"], ["skip", "这件不报"]]} />
          </Line>
          <NewDays what="报" value={form.activity.newDays} onChange={(newDays) => set("activity", { newDays })} />
        </Panel>
        )}

        {tab === "flow" && (
        <Panel filled={flowFilled} desc="自动给够赚的商品开加速，供货价会降到档位价。有一个规格不够赚，整件不开。" emptyText="每件至少赚多少还没填，不会开加速。开加速会降供货价，想用再填。">
          <Line label="每件至少赚">
            <Field className="w-28" type="number" min={0} step="0.1" prefix="¥" placeholder="没填不开"
              value={form.flow.minProfit} onChange={(event) => set("flow", { minProfit: event.target.value })} />
          </Line>
          <Line label="档位">
            <Segmented value={form.flow.level} onChange={(level) => set("flow", { level })} options={[["1", "普通"], ["2", "高级"], ["3", "超级"]]} />
          </Line>
          <Line label="加速多久">
            <Field className="w-24" type="number" min={1} max={30} suffix="天" value={form.flow.days} onChange={(event) => set("flow", { days: event.target.value })} />
            <label className="flex cursor-pointer items-center gap-2 text-[14px] text-slate-600">
              <input type="checkbox" className="size-4 accent-blue-600" checked={form.flow.autoRenew} onChange={(event) => set("flow", { autoRenew: event.target.checked })} />
              到期自动续
            </label>
          </Line>
          <NewDays what="开" value={form.flow.newDays} onChange={(newDays) => set("flow", { newDays })} />
        </Panel>
        )}
      </Card>

      <SaveBar show={dirty} saving={saving} text={firstTime ? "填好后保存，插件就按这套规则算" : "规则改了还没保存"} onSave={save}
        onCancel={firstTime ? undefined : () => setForm(initial)} />
    </div>
  );
}

// 报活动、流量加速各一页：上面一句说明会不会执行，下面是设置。
function Panel({ filled, desc, emptyText, children }: { filled: boolean; desc: string; emptyText: string; children: ReactNode }) {
  return (
    <div className="p-6">
      <p className={cn("text-[14px]", filled ? "text-slate-500" : "text-amber-700")}>{filled ? desc : emptyText}</p>
      <div className="mt-5 flex flex-col gap-4">{children}</div>
    </div>
  );
}

// 新品没销量时先别降价：上架不满几天的先不报、不开，空着就是新老一起。
function NewDays({ what, value, onChange }: { what: string; value: string; onChange: (value: string) => void }) {
  return (
    <Line label={`新品先不${what}`}>
      <span className="text-[14px] text-slate-600">上架不满</span>
      <Field className="w-24" aria-label={`上架不满几天先不${what}`} type="number" min={0} max={60} step={1} suffix="天" placeholder="不管" value={value} onChange={(event) => onChange(event.target.value)} />
      <span className="text-[14px] text-slate-600">的先不{what}，空着就是新老一起{what}</span>
    </Line>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="w-28 shrink-0 text-[14px] text-slate-500">{label}</span>
      {children}
    </div>
  );
}

// 右边的小账单：进价 10 元、重 200 克的商品，按现在的规则成本多少、什么价同意。
function Receipt({ items, minProfit }: { items: CostItem[]; minProfit: number }) {
  const lines = items.filter((item) => item.name && Number(item.value) > 0).map((item) => {
    const value = Number(item.value);
    const amount = item.kind === "percent" ? (10 * value) / 100 : item.kind === "per_kg" ? value * 0.2 : value;
    const how = item.kind === "percent" ? `进价×${value}%` : item.kind === "per_kg" ? `${value}元/公斤×0.2` : "";
    return { name: item.name, how, amount };
  });
  const cost = 10 + lines.reduce((sum, line) => sum + line.amount, 0);
  return (
    <div className="h-fit rounded-2xl bg-slate-50 p-4 text-[14px]">
      <div className="mb-2.5 text-[13px] text-slate-500">举个例子：进价 ¥10、重 200 克</div>
      <div className="flex flex-col gap-1 text-slate-600">
        <div className="flex justify-between"><span>进价</span><span className="tabular-nums">¥10</span></div>
        {lines.map((line, index) => (
          <div key={index} className="flex justify-between gap-2">
            <span className="truncate">{line.name}{line.how && <span className="ml-1 text-[12px] text-slate-400">{line.how}</span>}</span>
            <span className="tabular-nums">{yuan(line.amount)}</span>
          </div>
        ))}
        <div className="mt-1 flex justify-between border-t border-dashed border-slate-200 pt-2 font-medium text-slate-800">
          <span>成本</span><span className="tabular-nums">{yuan(cost)}</span>
        </div>
      </div>
      <div className="mt-3 rounded-xl bg-white px-3 py-2.5 text-[13px] leading-relaxed text-slate-600 ring-1 ring-slate-900/5">
        {minProfit ? <>加上要赚的 {yuan(minProfit)}，Temu 核价到 <b className="text-blue-600">{yuan(cost + minProfit)}</b> 才同意。</> : "填了每件至少赚多少，这里会算出什么价才同意。"}
      </div>
    </div>
  );
}
