import { useEffect, useRef, useState } from "react";
import { ArrowUp, KeyRound, Loader2, Maximize2, Plus, Square, SquarePen, X } from "lucide-react";
import { call, onDataChange, openDashboard, readAiKey } from "../api";
import { ASK_ONE, ASK_SOME, COMPARE, CHIPS, labels, pastedProducts } from "../ask";
import { Markdown } from "../Markdown";
import { PERIOD_NAME, ScopeProvider, useScope } from "../scope";
import { Author, Button, Card, Loading, cn, useData } from "../ui";
import { ChartView } from "./ChartView";
import { KeySetup } from "./KeySetup";
import { Opening } from "./Opening";
import { PICK_MAX, PickContext, ProductPicker, type Picked } from "./ProductPicker";
import { TodayPanel } from "./TodayPanel";
import { newChat, send, stopAsking, useChat, type AskScope, type Turn } from "./chat";

// 侧栏：方便看图、分析数据，用对话了解店铺现在的情况。整个侧栏就是一段对话：
// 挑了商品（点图里的商品名，或底下的「选商品」），问的就是这几个。
// 开头是「今天先动这几个」（哪个商品、为什么、怎么动），右上角小图标点开是今天的数据和今天自动化，接着问；问的是分析对比，不是今天出几单，回答里带图。不管 Temu 上的操作，填进价、规则、明细都在大页面。
export function SideApp() {
  return <ScopeProvider><Side /></ScopeProvider>;
}

function Side() {
  const { turns, stop } = useChat();
  // 侧栏不给选时段，固定近 7 天；想看别的时段去大页面，或打字问。
  const { period, mallId } = useScope();
  const [key, setKey] = useState("");
  // 在填密钥；waiting 是没密钥时问的那句，填好接着答。
  const [editing, setEditing] = useState(false);
  const [waiting, setWaiting] = useState("");
  const [text, setText] = useState("");
  const [seen, setSeen] = useState(0);
  const [picked, setPicked] = useState<Picked[]>([]);
  // 选商品开没开；开着时的字是先帮他填好的搜索词。
  const [picking, setPicking] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastRef = useRef<HTMLDivElement>(null);
  const shop = useData<any>("shop.todo", { mallId }, [seen]);
  const sales = useData<any>("afterSales.summary", { range: "30", mallId }, [seen]);

  useEffect(() => { readAiKey().then(setKey, () => {}); }, []);
  // 切回侧栏，或插件在 Temu 读到新东西，开头的数重新读一遍。
  useEffect(() => {
    const again = () => setSeen((value) => value + 1);
    const onShow = () => { if (document.visibilityState === "visible") again(); };
    document.addEventListener("visibilitychange", onShow);
    const stopWatch = onDataChange(again);
    return () => { document.removeEventListener("visibilitychange", onShow); stopWatch(); };
  }, []);
  // 新问一句就把这句顶到上面（最后一问留够高度才顶得上去），回答和图从上往下看，不追着最后一行跑。
  useEffect(() => { if (turns.length) lastRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }); }, [turns.length]);

  const error = shop.error || sales.error;
  const store = mallId ? shop.data?.stores.find((item: any) => item.mallId === mallId)?.storeName : undefined;
  const scopeOf = (about: Picked[]): AskScope => ({
    period, mallId, store, keys: about.map((item) => item.key),
    text: `${PERIOD_NAME[period]}、${store || "全部店铺"}${about.length ? `。正在看的商品：${about.map((item) => `${item.name}（编号 ${item.productId}）`).join("、")}` : ""}`,
  });
  // 现成问题：没挑商品问全店（底下只摆三个，别的打字也认），挑了一个、几个各有各的问法。
  const asks = picked.length > 1 ? ASK_SOME : picked.length ? ASK_ONE : COMPARE;
  const chips = picked.length ? Object.keys(asks) : CHIPS;
  const quick = (by: string, about = picked) => { if (!stop) send({ ...COMPARE, ...ASK_ONE, ...ASK_SOME }[by], scopeOf(about), { by, about }); };
  const choose = (products: Picked[]) => { setPicked(products); setPicking(null); if (products.length) quick(products.length > 1 ? "products" : "product", products); };
  const submit = async (value: string, withKey = key, about = picked) => {
    const question = value.trim().slice(0, 2000);
    if (!question || stop) return;
    setText("");
    const by = Object.keys(asks).find((name) => asks[name] === question);
    if (by) return quick(by);
    // 贴进来的是商品名或编号，直接分析，不用密钥。
    const pasted = await pastedProducts(call, question, mallId).catch(() => null);
    if (pasted?.search) { setPicked(pasted.products); setPicking(pasted.search); return; }
    if (pasted) return choose(pasted.products);
    if (!withKey) { setWaiting(question); setEditing(true); window.scrollTo(0, 0); return; }
    send(question, scopeOf(about), { key: withKey, about });
  };
  const closeKey = () => { setEditing(false); setText(waiting); setWaiting(""); };

  return (
    <PickContext.Provider value={(product) => choose([product])}>
      <header className="sticky top-0 z-30 flex h-12 items-center justify-between border-b border-slate-200/70 bg-white pl-4 pr-2">
        <h1 className="text-[15px] font-semibold text-slate-900">看店助手</h1>
        <div className="flex items-center text-[13px] text-slate-500">
          {turns.length > 0 && <button type="button" onClick={() => { newChat(); setPicked([]); window.scrollTo(0, 0); }} className="inline-flex h-9 items-center gap-1 rounded-lg px-2 hover:text-slate-900"><SquarePen className="size-3.5" />新对话</button>}
          <TodayPanel refresh={seen} />
          {/* 填过密钥的才有这个图标，用来换或删；没填过的，第一次打字问时才让填。 */}
          {key && <button type="button" aria-label="DeepSeek 密钥" title="DeepSeek 密钥" onClick={() => setEditing(true)} className="grid size-9 place-items-center rounded-lg hover:text-slate-900"><KeyRound className="size-4" /></button>}
          <button type="button" title="看明细、填进价、改规则" onClick={() => openDashboard()} className="inline-flex h-9 items-center gap-1 rounded-lg px-2 hover:text-slate-900"><Maximize2 className="size-3.5" />看大图</button>
        </div>
      </header>
      {editing ? (
        <main className="px-4 pb-8 pt-5">
          <KeySetup current={key} question={waiting} onCancel={closeKey} onDone={(next) => { const question = waiting; setKey(next); setWaiting(""); setEditing(false); if (next && question) submit(question, next); }} />
        </main>
      ) : error ? <p className="p-4 text-[14px] text-red-600">{error}</p> : !shop.data || !sales.data ? <Loading /> : (
        <>
          <main className="flex flex-col gap-5 px-4 pb-44 pt-4" aria-live="polite">
            <Opening todo={shop.data} pending={sales.data.totals.pending} refresh={() => setSeen((value) => value + 1)} />
            {turns.map((turn, index) => (
              <div key={index} ref={index === turns.length - 1 ? lastRef : undefined} className={cn("flex scroll-mt-16 flex-col gap-3", index === turns.length - 1 && "min-h-[calc(100dvh-17.5rem)]")}>
                <div className="max-w-[85%] self-end whitespace-pre-wrap break-words rounded-2xl bg-blue-600 px-3.5 py-2 text-[14px] text-white">
                  {turn.about?.length ? <span className="mb-0.5 block text-[12px] text-blue-100">{labels(turn.about).slice(0, 2).join("、")}{turn.about.length > 2 && ` 等 ${turn.about.length} 个`}</span> : null}
                  {turn.question}
                </div>
                <Answer turn={turn} onKey={() => setEditing(true)} onRetry={index === turns.length - 1 ? () => (turn.by ? quick(turn.by, turn.about) : submit(turn.question, key, turn.about)) : undefined} />
              </div>
            ))}
          </main>
          {!shop.data.ready && <Author className="fixed inset-x-0 bottom-0 z-20 bg-[#f4f6fa] pb-1 pt-1" />}
          {shop.data.ready && (
            <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200/70 bg-white pb-1 pt-2.5">
              {picked.length > 0 && (
                <div className="flex gap-1.5 overflow-x-auto px-4 pb-2 [scrollbar-width:none]" aria-label="正在看的商品">
                  {picked.map((item, index) => (
                    <span key={item.key} title={item.name} className="inline-flex h-8 shrink-0 items-center rounded-lg bg-blue-50 pl-2.5 text-[13px] text-blue-800">
                      <span className="truncate">{labels(picked, 12)[index]}</span>
                      <button type="button" aria-label={`不看${item.name}`} onClick={() => setPicked(picked.filter((other) => other.key !== item.key))} className="grid size-8 shrink-0 place-items-center text-blue-700 hover:text-blue-900"><X className="size-3.5" /></button>
                    </span>
                  ))}
                  {picked.length < PICK_MAX && <button type="button" onClick={() => setPicking("")} className={cn("inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-2 text-[13px] text-slate-600 hover:text-blue-700", picked.length > 1 && "order-first")}><Plus className="size-3.5" />加一个来比</button>}
                </div>
              )}
              <div className="flex flex-wrap gap-1.5 px-4 pb-2.5" aria-label="现成的对比">
                {!picked.length && <button type="button" onClick={() => setPicking("")} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-blue-200 bg-blue-50 px-2.5 text-[13px] text-blue-700 transition hover:border-blue-400"><Plus className="size-3.5" />选商品</button>}
                {chips.map((by) => <button key={by} type="button" disabled={Boolean(stop)} onClick={() => quick(by)} className="h-8 shrink-0 rounded-full border border-slate-200 px-2.5 text-[13px] text-slate-700 transition hover:border-blue-300 hover:text-blue-700 disabled:opacity-50">{asks[by]}</button>)}
              </div>
              <div className="mx-4 flex items-end gap-2 rounded-2xl border border-slate-200 bg-white p-1.5 pl-3.5 focus-within:border-blue-500">
                <textarea ref={inputRef} rows={1} value={text} maxLength={2000} aria-label="问题" placeholder={picked.length > 1 ? "问问这几个商品" : picked.length ? "问问这个商品" : "贴商品名，或问想比什么"}
                  className="field-sizing-content max-h-32 min-h-9 flex-1 resize-none bg-transparent py-1.5 text-[15px] text-slate-900 outline-none placeholder:text-slate-500"
                  onChange={(event) => setText(event.target.value)}
                  // 打拼音选字时的回车不算发送。
                  onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); submit(text); } }} />
                {stop
                  ? <button type="button" aria-label="停止" title="停止" onClick={stopAsking} className="grid size-9 shrink-0 place-items-center rounded-xl bg-slate-900 text-white hover:bg-slate-700"><Square className="size-3.5 fill-current" /></button>
                  : <button type="button" aria-label="发送" title="发送" disabled={!text.trim()} onClick={() => submit(text)} className="grid size-9 shrink-0 place-items-center rounded-xl bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-200 disabled:text-slate-400"><ArrowUp className="size-5" /></button>}
              </div>
              <Author className="pt-1" />
            </div>
          )}
          {picking !== null && <ProductPicker search={picking} mallId={mallId} value={picked} onDone={choose} onClose={() => setPicking(null)} />}
        </>
      )}
    </PickContext.Provider>
  );
}

function Answer({ turn, onKey, onRetry }: { turn: Turn; onKey: () => void; onRetry?: () => void }) {
  // 正在写的时候，表格最后半行先不显示，免得露出竖线。
  const answer = turn.state === "asking" ? turn.answer.replace(/\n\s*\|[^\n]*$/, (line) => (/\|\s*$/.test(line) && line.trim().length > 1 ? line : "")) : turn.answer;
  const words = answer && <Markdown text={answer} />;
  return (
    <Card className="flex flex-col gap-4 px-4 py-3.5">
      {/* 以图为主：上面一两句结论，下面全是图；还没写字时先在这里说在看什么。 */}
      {words}
      {turn.state === "asking" && <div className="flex items-center gap-2 text-[14px] text-slate-500"><Loader2 className="size-4 animate-spin" />{turn.answer ? "正在写…" : turn.looked.length ? `在看${turn.looked.at(-1)}…` : "在想要看哪些数…"}</div>}
      {turn.charts.map((chart, index) => <ChartView key={index} chart={chart} />)}
      {turn.state === "stopped" && <div className="text-[14px] text-slate-500">已停止</div>}
      {turn.state === "failed" && (
        <div className="flex flex-wrap items-center gap-3 text-[14px] text-red-600">
          {turn.error}
          {turn.needKey ? <Button className="h-8" onClick={onKey}>换密钥</Button> : onRetry && <Button className="h-8" onClick={onRetry}>再问一次</Button>}
        </div>
      )}
      {turn.state === "done" && !turn.by && <div className={cn("border-t border-slate-100 pt-2.5 text-[12px] text-slate-500")}>{turn.looked.length > 0 && `看了：${turn.looked.join("、")}。`}DeepSeek 写的，改价前再核一遍</div>}
    </Card>
  );
}
