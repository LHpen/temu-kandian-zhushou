import { useState } from "react";
import { Check, ChevronDown, PackageSearch, Search, Settings2 } from "lucide-react";
import { call } from "../api";
import { Button, Card, Empty, Field, Loading, PageTitle, SaveBar, Segmented, Thumb, cn, useData, useToast } from "../ui";

type Sku = { skuId: string; skuCode: string; spec: string; price: number | ""; weight: number | "" };
type Row = {
  id: string; ids: string[]; title: string; imageUrl: string; stores: string[]; price: number | ""; weight: number | "";
  seenIn: string[]; lastSeenAt: string; missingPrice: boolean; missingWeight: boolean; skus: Sku[];
};
type Change = { id: string; price?: string; weight?: string; skus?: Record<string, { price?: string; weight?: string }> };
type Filter = "missing" | "filled" | "all";

export function Costs() {
  const [filter, setFilter] = useState<Filter>("missing");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [changes, setChanges] = useState<Record<string, Change>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const { data, error, reload } = useData<any>("costs.list", { filter, query, page, pageSize: 50 });
  const rules = useData<any>("rules.get", {}).data;
  const dirty = Object.keys(changes).length;
  const counts = data?.counts;

  const setField = (id: string, field: "price" | "weight", value: string, skuId?: string) => {
    setChanges((all) => {
      const current: Change = all[id] ? { ...all[id], skus: { ...(all[id].skus || {}) } } : { id, skus: {} };
      if (skuId) current.skus![skuId] = { ...(current.skus![skuId] || {}), [field]: value };
      else current[field] = value;
      return { ...all, [id]: current };
    });
  };

  async function saveAll() {
    setSaving(true);
    try {
      const list = Object.values(changes).map((change) => ({
        id: change.id,
        ...("price" in change ? { price: change.price } : {}),
        ...("weight" in change ? { weight: change.weight } : {}),
        skus: Object.entries(change.skus || {}).map(([skuId, value]) => ({ skuId, ...value })),
      }));
      const result = await call<any>("costs.save", { changes: list });
      setChanges({});
      toast(`已保存 ${result.saved} 个商品`);
      reload();
    } catch (err: any) {
      toast(err.message, "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <PageTitle title="商品成本" hint="插件在 Temu 读到的商品会自动列在这里，填上进价就行。没填的商品插件不碰，不会乱报价。" />

      {rules && !rules.pricing?.configured && (
        <Card className="mb-5 flex items-center gap-4 border-blue-100 bg-gradient-to-r from-blue-50 to-white px-5 py-4">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-blue-600 text-white"><Settings2 className="size-5" /></div>
          <div className="flex-1">
            <div className="text-[15px] font-medium text-slate-900">第一次用，先设规则</div>
            <div className="mt-0.5 text-[13px] text-slate-500">告诉插件每件至少要赚多少、运费怎么算，它才知道什么价能同意。</div>
          </div>
          <Button variant="primary" onClick={() => { location.hash = "rules"; }}>去设置</Button>
        </Card>
      )}

      {counts?.all > 0 && <Progress filled={counts.filled} all={counts.all} />}

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <Segmented<Filter>
          value={filter}
          onChange={(value) => { setFilter(value); setPage(1); }}
          options={[
            ["missing", <>待填 <Count n={counts?.missing} hot /></>],
            ["filled", <>已填 <Count n={counts?.filled} /></>],
            ["all", <>全部 <Count n={counts?.all} /></>],
          ]}
        />
        <Field className="w-72" prefix={<Search className="size-4" />} placeholder="搜商品标题或编号" value={query}
          onChange={(event) => { setQuery(event.target.value); setPage(1); }} />
      </div>

      <Card>
        {error && <p className="p-5 text-sm text-red-600">{error}</p>}
        {!data ? <Loading /> : !data.rows.length ? (
          counts.all && filter === "missing" ? (
            <Empty icon={<Check className="size-7" />} title="都填好了">插件读到新商品会自动加进来，到时候回这里看「待填」。</Empty>
          ) : counts.all ? (
            <Empty title="没有对得上的商品" />
          ) : (
            <Empty icon={<PackageSearch className="size-7" />} title="还没有商品">
              打开 Temu 卖家后台，点右侧的「运营」按钮，再点「一键核价」。插件读到的商品会出现在这里。
            </Empty>
          )
        ) : (
          <>
            <div className="grid grid-cols-[1fr_9rem_8rem_4.5rem] gap-4 border-b border-slate-100 px-5 py-3 text-[13px] text-slate-400">
              <span>商品</span><span>进价</span><span>重量{data.needWeight ? "" : "（选填）"}</span><span className="text-right">状态</span>
            </div>
            <ul className="divide-y divide-slate-100">
              {data.rows.map((row: Row) => (
                <CostRow key={row.id} row={row} change={changes[row.id]} open={Boolean(open[row.id])} needWeight={data.needWeight}
                  onToggle={() => setOpen((all) => ({ ...all, [row.id]: !all[row.id] }))} onChange={setField} />
              ))}
            </ul>
            {data.pages > 1 && (
              <div className="flex items-center justify-center gap-3 border-t border-slate-100 py-4 text-[14px] text-slate-500">
                <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
                <span>第 {data.page} / {data.pages} 页</span>
                <Button disabled={page >= data.pages} onClick={() => setPage(page + 1)}>下一页</Button>
              </div>
            )}
          </>
        )}
      </Card>

      {data?.needWeight && <p className="mt-3 text-[13px] text-slate-400">你的头程运费按重量算，所以重量也要填，按打包好的一件算。</p>}

      <SaveBar show={dirty > 0} saving={saving} text={`改了 ${dirty} 个商品`} onSave={saveAll} onCancel={() => setChanges({})} />
    </div>
  );
}

function Count({ n, hot }: { n?: number; hot?: boolean }) {
  if (n === undefined) return null;
  return <span className={cn("ml-0.5 tabular-nums", hot && n > 0 ? "font-semibold text-amber-600" : "text-slate-400")}>{n}</span>;
}

function Progress({ filled, all }: { filled: number; all: number }) {
  const percent = Math.round((filled / all) * 100);
  const left = all - filled;
  return (
    <Card className="mb-5 px-5 py-4">
      <div className="flex items-baseline justify-between">
        <div className="text-[15px] text-slate-700">
          {left > 0 ? <>还有 <b className="text-[20px] font-semibold text-amber-600">{left}</b> 个商品没填进价</> : <span className="font-medium text-emerald-600">全部商品都填好了</span>}
        </div>
        <div className="text-[13px] text-slate-400">已填 {filled} / {all}</div>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100">
        <div className="h-full rounded-full bg-gradient-to-r from-blue-500 to-emerald-500 transition-all" style={{ width: `${percent}%` }} />
      </div>
    </Card>
  );
}

function CostRow({ row, change, open, needWeight, onToggle, onChange }: {
  row: Row; change?: Change; open: boolean; needWeight: boolean;
  onToggle: () => void; onChange: (id: string, field: "price" | "weight", value: string, skuId?: string) => void;
}) {
  const value = (field: "price" | "weight") => (change && field in change ? change[field]! : String(row[field] ?? ""));
  const skuValue = (sku: Sku, field: "price" | "weight") => {
    const edited = change?.skus?.[sku.skuId];
    return edited && field in edited ? edited[field]! : String(sku[field] ?? "");
  };
  const missing = row.missingPrice || row.missingWeight;
  return (
    <li className={cn("px-5 py-3.5 transition", change && "bg-blue-50/40")}>
      <div className="grid grid-cols-[1fr_9rem_8rem_4.5rem] items-center gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <Thumb src={row.imageUrl} size="lg" />
          <div className="min-w-0">
            <div className="line-clamp-1 text-[15px] font-medium text-slate-800">{row.title || "（没读到标题）"}</div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 text-[13px] text-slate-400">
              <span>编号 {row.ids[0]}</span>
              {row.stores[0] && <span>{row.stores.join("、")}</span>}
              {row.skus.length > 1 && (
                <button type="button" onClick={onToggle} className="inline-flex items-center gap-0.5 text-blue-600 hover:text-blue-700">
                  {row.skus.length} 个规格 · 分开填<ChevronDown className={cn("size-3.5 transition", open && "rotate-180")} />
                </button>
              )}
            </div>
          </div>
        </div>
        <Field type="number" min={0} step="0.01" prefix="¥" placeholder="必填" warn={row.missingPrice && !value("price")}
          value={value("price")} onChange={(event) => onChange(row.id, "price", event.target.value)} />
        <Field type="number" min={0} step="1" suffix="克" placeholder={needWeight ? "必填" : "选填"} warn={row.missingWeight && !value("weight")}
          value={value("weight")} onChange={(event) => onChange(row.id, "weight", event.target.value)} />
        <div className="flex justify-end">
          {missing
            ? <span className="inline-flex items-center gap-1.5 text-[13px] text-amber-600"><i className="size-1.5 rounded-full bg-amber-500" />{row.missingPrice ? "待填" : "缺重量"}</span>
            : <span className="inline-flex items-center gap-1 text-[13px] text-emerald-600"><Check className="size-4" />已填</span>}
        </div>
      </div>
      {open && (
        <div className="mt-3 ml-[4.375rem] rounded-xl bg-slate-50 p-2">
          {row.skus.map((sku) => (
            <div key={sku.skuId} className="grid grid-cols-[1fr_9rem_8rem_4.5rem] items-center gap-4 rounded-lg px-3 py-1.5">
              <div className="min-w-0 text-[13px]">
                <span className="text-slate-700">{sku.spec || "（没读到规格）"}</span>
                <span className="ml-2 text-slate-400">{sku.skuCode ? `货号 ${sku.skuCode}` : ""}</span>
              </div>
              <Field type="number" min={0} step="0.01" prefix="¥" placeholder="同上" className="h-9"
                value={skuValue(sku, "price")} onChange={(event) => onChange(row.id, "price", event.target.value, sku.skuId)} />
              <Field type="number" min={0} step="1" suffix="克" placeholder="同上" className="h-9"
                value={skuValue(sku, "weight")} onChange={(event) => onChange(row.id, "weight", event.target.value, sku.skuId)} />
              <span />
            </div>
          ))}
          <p className="px-3 pb-1 pt-1.5 text-[12px] text-slate-400">规格空着就按整件的进价和重量算。</p>
        </div>
      )}
    </li>
  );
}
