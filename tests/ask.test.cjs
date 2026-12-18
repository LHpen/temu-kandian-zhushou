const test = require("node:test");
const assert = require("node:assert/strict");
const { createEngine, memoryStorage } = require("../extension/core/engine.js");

const row = (productId, extra = {}) => ({ productId, siteId: "100", siteName: "美国站", name: `商品${productId}`, imageUrl: "", exposure: 100, clicks: 0, carts: 0, orders: 0, pieces: 0, expRel: null, onSale: true, limited: false, listedAt: 0, ...extra });
async function shopEngine() {
  const engine = createEngine(memoryStorage());
  await engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us",
    week: { day: "2026-12-17", total: 3, rows: [row("1", { orders: 3, clicks: 30, exposure: 900 }), row("2", { clicks: 25, carts: 4 }), row("3", { limited: true, expRel: -0.6 })] } });
  await engine.call("costs.save", { changes: [{ id: "1", price: "12.5" }] });
  return engine;
}
// 假的 DeepSeek：按顺序吐准备好的回答，拆成零碎的小段发，记下每次收到什么。
function fakeDeepSeek(replies) {
  const sent = [];
  const fetcher = async (url, init) => {
    sent.push({ url, auth: init.headers.Authorization, body: init.body ? JSON.parse(init.body) : null });
    const reply = replies[sent.length - 1];
    if (typeof reply === "number") return new Response("{}", { status: reply });
    const bytes = new TextEncoder().encode(`: keep-alive\n\n${reply.map((delta, index) => `data: ${JSON.stringify({ choices: [{ delta, finish_reason: index === reply.length - 1 ? (reply.some((d) => d.tool_calls) ? "tool_calls" : "stop") : null }] })}\n\n`).join("")}data: [DONE]\n\n`);
    return new Response(new ReadableStream({ start(controller) { for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7)); controller.close(); } }));
  };
  return { sent, fetcher };
}

test("问数据：先查本机的数再回答，思考和查询原样带回去，接着问也带着", async () => {
  const { ask } = await import("../dashboard/src/ask.ts");
  const engine = await shopEngine();
  const { sent, fetcher } = fakeDeepSeek([
    [{ reasoning_content: "要先" }, { reasoning_content: "查商品" }, { tool_calls: [{ index: 0, id: "c1", function: { name: "products", arguments: "" } }] }, { tool_calls: [{ index: 0, function: { arguments: '{"period":"7","so' } }] }, { tool_calls: [{ index: 0, function: { arguments: 'rt":"orders","limit":1}' } }] }, {}],
    [{ reasoning_content: "够了" }, { content: "卖得最好的是" }, { content: "**商品1**" }, {}],
    [{ content: "不客气" }, {}],
  ]);
  const looked = [];
  const texts = [];
  const first = await ask({ key: "k", history: [], question: "哪个卖得最好", call: engine.call, fetcher, onText: (text) => texts.push(text), onLook: (what) => looked.push(what) });
  assert.equal(first.answer, "卖得最好的是**商品1**");
  assert.deepEqual(looked, ["近 7 天商品"]);
  assert.equal(texts.at(-1), first.answer);
  const second = sent[1].body.messages;
  assert.deepEqual(second.map((item) => item.role), ["system", "user", "assistant", "tool"]);
  assert.equal(second[2].reasoning_content, "要先查商品");
  const result = JSON.parse(second[3].content);
  assert.equal(second[3].tool_call_id, "c1");
  assert.deepEqual([result.符合条件的共几个, result.商品.length, result.商品[0].出单, result.商品[0].进价], [3, 1, 3, 12.5]);
  await ask({ key: "k", history: first.history, question: "谢谢", call: engine.call, fetcher, onText() {}, onLook() {} });
  assert.deepEqual(sent[2].body.messages.map((item) => item.role), ["system", "user", "assistant", "tool", "assistant", "user"]);
  assert.equal(sent[2].body.messages[4].reasoning_content, "够了");
});

test("问数据：密钥错、没钱说清楚；一直查不完时最后一轮逼它回答；聊太长从头整段丢", async () => {
  const { ask, trimHistory, AskError } = await import("../dashboard/src/ask.ts");
  const engine = await shopEngine();
  const run = (replies) => { const fake = fakeDeepSeek(replies); return { fake, done: ask({ key: "k", history: [], question: "q", call: engine.call, fetcher: fake.fetcher, onText() {}, onLook() {} }) }; };
  await assert.rejects(run([401]).done, (error) => error instanceof AskError && error.code === "key");
  await assert.rejects(run([402]).done, /充值/);
  const look = [{ tool_calls: [{ index: 0, id: "c", function: { name: "rules", arguments: "坏的" } }] }, {}];
  const { fake, done } = run([...Array(7).fill(look), [{ content: "就这些" }, {}]]);
  assert.equal((await done).answer, "就这些");
  assert.equal(fake.sent.at(-1).body.tool_choice, "none");
  assert.match(fake.sent[1].body.messages.at(-1).content, /出错/);
  const long = [{ role: "user", content: "旧".repeat(50) }, { role: "assistant", content: "答" }, { role: "user", content: "新" }, { role: "assistant", content: "答" }];
  assert.deepEqual(trimHistory(long, 120).map((item) => item.content), ["新", "答"]);
});

test("问数据：只能读；不发售后单号；密钥不进备份", async () => {
  const { runTool, TOOLS } = await import("../dashboard/src/ask.ts");
  const storage = memoryStorage({ "ops.ai": { key: "sk-secret" } });
  const engine = createEngine(storage);
  await engine.call("/api/saas/plugin/temu-after-sales/result", { mallId: "777", storeName: "店A", items: [{ id: "AS-9", parentSn: "PO-1", orderSn: "SO-1", productName: "杯垫", reason: "质量问题", statusText: "待处理", quantity: 1, appliedAt: Date.now() }] });
  const before = JSON.stringify(storage.data);
  const used = new Set();
  const call = (path, body) => { used.add(path); return engine.call(path, body); };
  for (const { function: { name } } of TOOLS) for (const kind of ["pricing", "activity", "flow"]) {
    const text = JSON.stringify(await runTool(call, name, { kind }));
    assert.ok(!/AS-9|PO-1|SO-1|sk-secret/.test(text), name);
  }
  assert.equal(JSON.stringify(storage.data), before);
  assert.deepEqual([...used].filter((path) => !["shop.summary", "shop.compare", "shop.products", "ask.products", "afterSales.summary", "costs.list", "rules.get", "records.pricing", "records.activity", "records.flow"].includes(path)), []);
  assert.match(JSON.stringify(await runTool(call, "after_sales", {})), /杯垫/);
  assert.ok(!JSON.stringify(await engine.call("data.export")).includes("sk-secret"));
});

test("问数据：图里的数从店里取，DeepSeek 只点名；没说时段店铺按侧栏选的", async () => {
  const { ask } = await import("../dashboard/src/ask.ts");
  const engine = await shopEngine();
  const { sent, fetcher } = fakeDeepSeek([
    [{ tool_calls: [{ index: 0, id: "c1", function: { name: "show_chart", arguments: '{"chart":"products","of":"orders"}' } }, { index: 1, id: "c2", function: { name: "show_chart", arguments: '{"chart":"trend","of":"orders"}' } }] }, {}],
    [{ content: "商品1 卖得最好" }, {}],
  ]);
  const charts = [];
  await ask({ key: "k", history: [], question: "谁卖得好", call: engine.call, scope: { text: "近 7 天、店A", period: "7", store: "店A" }, fetcher, onText() {}, onLook() {}, onChart: (chart) => charts.push(chart) });
  assert.match(sent[0].body.messages[0].content, /现在选的是：近 7 天、店A/);
  assert.deepEqual(charts.map((chart) => [chart.title, chart.rows.map((item) => [item.name, item.bars[0].value])]), [["近 7 天出单最多的商品", [["商品1", 3]]]]);
  const [first, second] = sent[1].body.messages.slice(-2).map((item) => JSON.parse(item.content));
  assert.match(first.图里[0], /商品1，编号 1，3 单/);
  assert.equal(first.chart, undefined);
  assert.match(second.没画成, /隔天/);
  // 它只查了数、没画图，就按它查的补一张，别空着。
  const lazy = fakeDeepSeek([[{ tool_calls: [{ index: 0, id: "c1", function: { name: "products", arguments: '{"sort":"clicks"}' } }] }, {}], [{ content: "答" }, {}]]);
  const added = [];
  await ask({ key: "k", history: [], question: "q", call: engine.call, fetcher: lazy.fetcher, onText() {}, onLook() {}, onChart: (chart) => added.push(chart) });
  assert.deepEqual(added.map((chart) => chart.title), ["近 7 天点击最多的商品"]);
  // 一次最多 3 张图，多的不给客户看、告诉它；单个商品的图写清是谁。
  const draw = (id, name, args) => ({ index: Number(id), id: `c${id}`, function: { name, arguments: JSON.stringify(args) } });
  const many = fakeDeepSeek([[{ tool_calls: [draw(0, "product", { keyword: "商品1" }), draw(1, "show_chart", { chart: "products", of: "orders" }), draw(2, "show_chart", { chart: "products", of: "clicks" }), draw(3, "show_chart", { chart: "products", of: "exposure" })] }, {}], [{ content: "答" }, {}]]);
  const capped = [];
  await ask({ key: "k", history: [], question: "q", call: engine.call, fetcher: many.fetcher, onText() {}, onLook() {}, onChart: (chart) => capped.push(chart.title) });
  assert.deepEqual(capped, ["商品1：近 7 天，和全店平均", "近 7 天出单最多的商品", "近 7 天点击最多的商品"]);
  assert.match(many.sent[1].body.messages.at(-1).content, /图够 3 张/);
  assert.ok(!/图够/.test(many.sent[1].body.messages.at(-2).content));
});

test("对比：和上期比能说出是哪一步变了、哪个商品在拖；没存够上一期就直说", async () => {
  const { COMPARE, quickAnswer, compare } = await import("../dashboard/src/ask.ts");
  const engine = createEngine(memoryStorage());
  const sync = (day, rows) => engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us", week: { day, total: rows.length, rows } });
  const run = (by, period = "7") => quickAnswer(engine.call, COMPARE[by], { period, mallId: "" });
  await sync("2026-12-09", [row("1", { exposure: 1000, clicks: 100, carts: 20, orders: 10 }), row("2", { exposure: 1000, clicks: 100, orders: 4 }), row("9", { exposure: 100, clicks: 10, orders: 3 })]);
  const early = await run("period");
  assert.match(early.answer, /存够 7 天/);
  // 商品 9 这期连曝光都没了；12-17 找不到正好 7 天前的，往前找一天。
  await sync("2026-12-17", [row("1", { exposure: 1000, clicks: 100, carts: 20, orders: 4, expRel: 0 }), row("2", { exposure: 1000, clicks: 100, orders: 5, expRel: 0 }), row("3", { exposure: 1000, clicks: 10, expRel: 1 })]);
  const period = await run("period");
  assert.match(period.answer, /出 9 单，上一期 17 单，\*\*少了 47%\*\*。主要是\*\*成交率\*\*低了（8\.1% → 4\.3%）/);
  assert.deepEqual([period.charts[0].kind, period.charts[0].title, period.charts[0].rows[0].texts], ["pairs", "12/11–12/17 比 12/3–12/9", ["2100", "3000"]]);
  const movers = await run("movers");
  assert.deepEqual(movers.charts.map((chart) => chart.rows.map((item) => [item.name, ...item.bars.map((bar) => bar.value)])), [[["商品1", 10, 4], ["商品9", 3, 0]], [["商品2", 4, 5]]]);
  assert.match(movers.charts[0].rows[0].note, /看到了不买/);
  assert.match(movers.charts[0].rows[1].note, /下架/);
  assert.match(movers.answer, /少了 9 单，涨的补回 1 单/);
  const click = await run("click");
  assert.deepEqual(click.charts[0].rows.map((item) => [item.name, item.note]), [["商品3", "少了约 60 次点击"]]);
  assert.match((await run("sold")).answer, /好卖的 2 个，有人点但没卖出的 1 个。差得最多的是\*\*点击率\*\*/);
  const two = await compare(engine.call, "products", { period: "7", mallId: "" }, ["商品1", "商品3"]);
  assert.deepEqual(two.charts[0].rows.map((item) => item.name), ["曝光", "点击", "加购", "出单", "点击率", "加购率", "成交率"]);
  assert.match((await run("stores")).answer, /只读过一家店/);
});

test("对比：做过加速的和没做的比；两家店比", async () => {
  const { compareShop, saveShopSync } = require("../extension/core/shop.js");
  const state = {};
  for (const [mallId, orders] of [["777", 2], ["888", 5]]) saveShopSync(state, { mallId, storeName: `店${mallId}`, periods: { week: { day: "2026-12-17", rows: [row("1", { exposure: 300, orders, expRel: 2 }), row("2", { exposure: 100, expRel: 0 }), row("3", { exposure: 50, expRel: -0.5 })] } } });
  const flow = [["1", "2026-12-12"], ["2", "2026-12-14"], ["2", "2026-12-01"]].map(([id, day]) => ({ outcome: "success", mallId: "777", localProductId: id, at: `${day}T04:00:00Z` }));
  const made = compareShop(state, { flow, productOf: (item) => ({ localProductId: item.productId }) });
  // 商品 2 上一期就开着加速，两边都不算。
  assert.deepEqual(made.effect.flow, { count: 1, before: 100, now: 300 });
  assert.deepEqual([made.effect.rest.count, made.effect.activity.count], [4, 0]);
  assert.deepEqual(made.byStore.map((item) => [item.storeName, item.orders]), [["店888", 5], ["店777", 2]]);
});

test("对比：今天换成昨天比；没数时每个问题都说得清楚；DeepSeek 用对比会直接带图", async () => {
  const { QUICK, COMPARE, quickAnswer, ask } = await import("../dashboard/src/ask.ts");
  const engine = await shopEngine();
  assert.match((await quickAnswer(engine.call, COMPARE.period, { period: "today", mallId: "" })).answer, /昨天/);
  assert.match((await quickAnswer(engine.call, COMPARE.buy, { period: "7", mallId: "" })).answer, /低了三成以上。最亏的是\*\*商品2/);
  for (const period of ["today", "7"]) for (const question of QUICK) for (const call of [engine.call, createEngine(memoryStorage()).call]) {
    const { answer } = await quickAnswer(call, question, { period, mallId: "" });
    assert.ok(answer && !/undefined|NaN|Infinity|null/.test(answer), `${question} ${answer}`);
  }
  const { sent, fetcher } = fakeDeepSeek([[{ tool_calls: [{ index: 0, id: "c1", function: { name: "compare", arguments: '{"by":"buy"}' } }] }, {}], [{ content: "先看价格" }, {}]]);
  const charts = [];
  await ask({ key: "k", history: [], question: "谁光点不买", call: engine.call, fetcher, onText() {}, onLook() {}, onChart: (chart) => charts.push(chart.title) });
  assert.deepEqual(charts, ["近 7 天成交率比全店低的商品"]);
  const result = JSON.parse(sent[1].body.messages.at(-1).content);
  assert.match(result.结论, /商品2/);
  assert.equal(result.charts, undefined);
});

test("对比：单量太少不硬挑毛病；昨天的数没更新到时说清楚是哪天的", async () => {
  const { COMPARE, quickAnswer } = await import("../dashboard/src/ask.ts");
  const engine = createEngine(memoryStorage());
  const rows = [row("1", { exposure: 2000, clicks: 100, orders: 2 }), row("2", { exposure: 300, clicks: 12 })];
  await engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us", week: { day: "2026-01-02", total: 2, rows }, yesterday: { day: "2026-01-02", rows } });
  const { answer } = await quickAnswer(engine.call, COMPARE.buy, { period: "yesterday", mallId: "" });
  assert.match(answer, /没有商品的成交率明显比全店低/);
  assert.match((await quickAnswer(engine.call, COMPARE.period, { period: "yesterday", mallId: "" })).answer, /昨天的数还没更新到，这是 1\/2 的/);
});

test("单个商品：说出卡在哪一步、和上一期比、做过什么；几个商品放一起比", async () => {
  const { compare, runTool, ask } = await import("../dashboard/src/ask.ts");
  const storage = memoryStorage();
  const engine = createEngine(storage);
  const sync = (day, rows) => engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us", week: { day, total: rows.length, rows } });
  await sync("2026-12-10", [row("1", { exposure: 1000, clicks: 100, orders: 20 }), row("2", { exposure: 2000, clicks: 200, orders: 20 }), row("9", { exposure: 100, clicks: 10, orders: 3 })]);
  await sync("2026-12-17", [row("1", { exposure: 1000, clicks: 100, carts: 9, orders: 0, expRel: 0 }), row("2", { exposure: 2000, clicks: 200, carts: 20, orders: 20, expRel: 0 }), row("3", { exposure: 3000, clicks: 30, expRel: 1 }), row("4", { exposure: 20, clicks: 1 }), row("5", { exposure: 100, clicks: 25, carts: 4 })]);
  await engine.call("costs.save", { changes: [{ id: "2", price: "12.5" }] });
  await engine.call("/api/saas/plugin/temu-after-sales/result", { mallId: "777", storeName: "店A", items: [{ id: "AS-9", parentSn: "PO-1", orderSn: "SO-1", productName: "商品2", reason: "质量问题", statusText: "待处理", quantity: 2, appliedAt: Date.now() }] });
  const run = (by, ids, period = "7") => compare(engine.call, by, { period, mallId: "", keys: ids.map((id) => `777:${id}:100`) });

  const one = await run("product", ["1"]);
  assert.match(one.answer, /曝光 1000，排全店第 3；100 次点击，出 0 单。\*\*成交率低\*\*，0%，全店 5\.6%.*多半卡在价格。先看价格/);
  assert.deepEqual(one.charts[0].rows.map((item) => item.texts), [["10%", "5.8%"], ["9.0%", "9.3%"], ["0%", "5.6%"]]);
  assert.match((await run("product", ["3"])).answer, /\*\*点击率低\*\*.*先换主图/);
  assert.match((await run("product", ["4"])).answer, /看到的人太少/);
  // 曝光不多，但点的人够了还没出单，和「谁光点不买」说得一样：先看价格。
  assert.match((await run("product", ["5"])).answer, /成交率低.*先看价格/);
  assert.match((await run("product", ["9"])).answer, /没有数。这段时间没有曝光/);
  assert.match((await run("change", ["1"])).answer, /出 0 单，上一期 20 单/);
  assert.equal((await run("change", ["1"])).charts[0].title, "12/11–12/17 比 12/4–12/10");
  assert.match((await run("change", ["9"])).answer, /下架/);
  assert.match((await run("work", ["2"])).answer, /插件没给它做过\n- \*\*售后\*\*：近 30 天退了 2 件，都是质量问题/);

  const two = await run("products", ["1", "2"]);
  assert.equal(two.charts[0].kind, "pairs");
  assert.match(two.answer, /卖得最好的是\*\*商品2\*\*，20 单/);
  assert.deepEqual((await run("products", ["1", "2", "3"])).charts.map((chart) => chart.rows.length), [3, 3, 3, 3]);
  assert.match((await run("changes", ["1", "2"])).answer, /变得最多的是\*\*商品1\*\*，20 单掉到 0 单/);
  for (const by of ["product", "change", "work", "products", "changes"]) for (const period of ["today", "yesterday", "7", "30"]) for (const ids of [[], ["1"], ["1", "404"], ["1", "2", "3", "4", "9"]]) {
    const { answer } = await run(by, ids, period);
    assert.ok(answer && !/undefined|NaN|Infinity|null/.test(answer), `${by} ${period} ${answer}`);
  }
  // DeepSeek 没点名时看的是客户挑的那个，点了名按它点的；售后单号不给它。
  assert.match(JSON.stringify(await runTool(engine.call, "product", { of: "work", keys: ["777:2:100"] })), /质量问题/);
  assert.ok(!/AS-9|PO-1|SO-1/.test(JSON.stringify(await runTool(engine.call, "product", { of: "work", keyword: "商品2" }))));
  assert.match(JSON.stringify(await runTool(engine.call, "product", { of: "product", keyword: "没有的" })), /没找到「没有的」/);
  const { sent, fetcher } = fakeDeepSeek([[{ tool_calls: [{ index: 0, id: "c1", function: { name: "product", arguments: '{"of":"product"}' } }] }, {}], [{ content: "先看价格" }, {}]]);
  const charts = [];
  await ask({ key: "k", history: [], question: "它怎么改", call: engine.call, scope: { text: "近 7 天。正在看的商品：商品1（编号 1）", period: "7", keys: ["777:1:100"] }, fetcher, onText() {}, onLook() {}, onChart: (chart) => charts.push(chart.title) });
  assert.match(JSON.parse(sent[1].body.messages.at(-1).content).结论, /成交率低/);
  assert.deepEqual(charts, ["近 7 天，它和全店平均"]);
  // 比全店好但自己在掉的，不能叫好苗子；名字截短后一样的，用编号尾号分开。
  const long = "夏季新款大码宽松透气速干运动短袖男女同款";
  await sync("2026-12-18", [row("1", { exposure: 1000, clicks: 100 }), row("2", { exposure: 2000, clicks: 200, orders: 12 }), row("9901", { name: `${long}黑色`, orders: 1 }), row("9902", { name: `${long}白色` })]);
  assert.match((await run("product", ["2"])).answer, /\*\*出单在掉\*\*，上一期 20 单/);
  assert.match((await run("products", ["9901", "9902"])).answer, /尾号9901 .*\n- \*\*尾号9901 .*\n- \*\*尾号9902 /);
});

test("贴商品名就能搜到：标点大小写不一样、带省略号、贴编号、这周没曝光都行；问题不会被当成商品名", async () => {
  const { pastedProducts } = await import("../dashboard/src/ask.ts");
  const engine = createEngine(memoryStorage());
  const rows = [row("601099501", { name: "夏季 Quick-Dry T恤（男女同款），宽松大码" }), row("601099502", { name: "硅胶杯垫" }), row("601099503", { name: "硅胶杯垫收纳盒" })];
  await engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us", week: { day: "2026-12-17", total: 3, rows }, month: { day: "2026-12-17", rows: [...rows, row("601099504", { name: "复古台灯", exposure: 900 })] } });
  const paste = async (text) => { const found = await pastedProducts(engine.call, text, ""); return found && [found.products.map((item) => item.productId), found.search]; };
  assert.deepEqual(await paste(" 夏季 quick dry Ｔ恤(男女同款) 宽松大码 "), [["601099501"], undefined]);
  assert.deepEqual(await paste("夏季 Quick-Dry T恤（男女…"), [["601099501"], undefined]);
  assert.deepEqual(await paste("商品编号：601099503"), [["601099503"], undefined]);
  assert.deepEqual(await paste("硅胶杯垫"), [["601099502"], undefined]);
  assert.deepEqual(await paste("硅胶"), [[], "硅胶"]);
  assert.deepEqual(await paste("硅胶杯垫\n复古台灯\n"), [["601099502", "601099504"], undefined]);
  for (const text of ["硅胶杯垫怎么改价", "第一个怎么改？", "7", "？？", "硅胶杯垫\n为什么卖不动"]) assert.equal(await paste(text), null, text);
  const lamp = (await engine.call("ask.products", { period: "week", query: "台灯", anyTime: true })).rows[0];
  assert.deepEqual([lamp.quiet, lamp.exposure], [true, 0]);
  assert.equal((await engine.call("ask.products", { period: "week", query: "台灯" })).total, 0);
  assert.equal(await pastedProducts(createEngine(memoryStorage()).call, "硅胶杯垫", ""), null);
});

test("434 次曝光 1 次点击要算点击率低；先动谁有图；没记录不等于客户没做过", async () => {
  const { compare, runTool } = await import("../dashboard/src/ask.ts");
  const engine = createEngine(memoryStorage());
  await engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us", week: { day: "2026-12-17", total: 4, rows: [
    row("1", { exposure: 10000, clicks: 350, orders: 5, expRel: -0.2 }), row("2", { exposure: 434, clicks: 1, expRel: -0.2 }), row("3", { exposure: 346, clicks: 9, expRel: -0.2 }), row("4", { exposure: 60, clicks: 0, expRel: -0.2 }),
  ] } });
  const scope = { period: "7", mallId: "" };
  const click = await compare(engine.call, "click", scope);
  assert.deepEqual(click.charts[0].rows.map((item) => item.name), ["商品2"]);
  // 单看它也得是一个说法，不能说「看到的人太少」。
  assert.match((await compare(engine.call, "product", { ...scope, keys: ["777:2:100"] })).answer, /点击率低/);
  // 没存过上一期，也要画出全店曝光掉了多少。
  const period = await compare(engine.call, "period", scope);
  assert.deepEqual([period.charts[0].title, period.charts[0].rows[0].change.toFixed(2)], ["近 7 天，全店曝光比上一期", "-0.20"]);
  const cart = await runTool(engine.call, "show_chart", { chart: "products", of: "cart_no_pay" });
  assert.match(cart.没画成, /没有加购了没付款/);
  await engine.call("/api/saas/plugin/temu-shop/result", { mallId: "888", storeName: "店B", region: "us", week: { day: "2026-12-17", total: 3, rows: [row("7", { clicks: 30, carts: 2 }), row("8", { clicks: 9, carts: 4 }), row("9", { clicks: 40, carts: 9, orders: 1 })] } });
  assert.deepEqual((await runTool(engine.call, "show_chart", { chart: "products", of: "cart_no_pay" })).charts[0].rows.map((item) => [item.name, item.bars[0].text]), [["商品8", "加购 4"], ["商品7", "加购 2"]]);
  // 只画了前几个时要告诉它，免得说成「一共几个」。
  assert.match((await runTool(engine.call, "show_chart", { chart: "products", of: "cart_no_pay", limit: 1 })).画好了, /共 2 个，先列 1 个/);
  const todo = await runTool(engine.call, "show_chart", { chart: "todo" });
  assert.ok(todo.没画成 || todo.charts[0].rows.every((item) => item.note));
  assert.match((await runTool(engine.call, "work_records", { kind: "flow" })).说明, /不能说他没做过/);
});
