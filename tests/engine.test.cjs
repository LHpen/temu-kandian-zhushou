// 本地引擎的流程测试：成本表自动登记、填进价后核价、提交后记录、报活动和流量加速认得成本表、规则校验、备份导入。
const test = require("node:test");
const assert = require("node:assert/strict");
const { createEngine, memoryStorage } = require("../extension/core/engine.js");

const RULES = {
  pricing: { minProfit: 5, costItems: [{ name: "包装费", kind: "fixed", value: 1 }, { name: "头程运费", kind: "per_kg", value: 20 }] },
  activity: { mode: "profit", minProfit: 3, raiseToFloor: true },
  flow: { minProfit: 4, level: 1, days: 7, autoRenew: false },
};

function pendingItems() {
  return [
    { priceOrderId: "9001", rawPriceOrderId: 9001, times: 0, spuId: "111", productName: "猫咪杯垫", imageUrl: "https://img/1.jpg", skuId: "5001", rawSkuId: 5001, skuCode: "CAT-RED", skuSpec: "红色", supplierPrice: 30, suggestSupplyPrice: 25, siteId: "100", siteName: "美国站" },
    { priceOrderId: "9001", rawPriceOrderId: 9001, times: 0, spuId: "111", productName: "猫咪杯垫", imageUrl: "https://img/1.jpg", skuId: "5002", rawSkuId: 5002, skuCode: "CAT-BLUE", skuSpec: "蓝色", supplierPrice: 30, suggestSupplyPrice: 25, siteId: "100", siteName: "美国站" },
    { priceOrderId: "9002", rawPriceOrderId: 9002, times: 0, spuId: "222", productName: "狗狗钥匙扣", imageUrl: "", skuId: "6001", rawSkuId: 6001, skuCode: "", skuSpec: "", supplierPrice: 12, suggestSupplyPrice: 8, siteId: "100", siteName: "美国站" },
  ];
}

test("没设规则时让客户先去设规则", async () => {
  const engine = createEngine(memoryStorage());
  const result = await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", storeName: "店A", items: pendingItems() });
  assert.equal(result.needsRule, true);
});

test("读到的商品自动进成本表；没填进价的跳过，填了就按成本算", async () => {
  const engine = createEngine(memoryStorage());
  await engine.call("rules.save", RULES);
  const first = await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", storeName: "店A", items: pendingItems() });
  assert.equal(first.preview.readyCount, 0);
  assert.equal(first.preview.missingCostCount, 2);
  assert.match(first.preview.rows[0].reason, /进价/);

  const list = await engine.call("costs.list", { filter: "missing" });
  assert.equal(list.counts.all, 2);
  assert.equal(list.needWeight, true);
  const cat = list.rows.find((row) => row.id === "111");
  assert.equal(cat.skus.length, 2);

  // 猫咪杯垫：整件进价 10、重量 100g → 成本 10 + 包装 1 + 头程 2 = 13，底线 18，Temu 给 25 → 同意。
  // 狗狗钥匙扣：进价 6、50g → 6 + 1 + 1 = 8，底线 13，Temu 给 8 → 重报。
  await engine.call("costs.save", { changes: [{ id: "111", price: 10, weight: 100 }, { id: "222", price: 6, weight: 50 }] });
  const second = await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", storeName: "店A", items: pendingItems() });
  assert.equal(second.preview.readyCount, 2);
  const byId = Object.fromEntries(second.preview.rows.map((row) => [row.id, row]));
  assert.equal(byId["9001"].status, "agree");
  assert.equal(byId["9001"].cost.max, 13);
  assert.equal(byId["9002"].status, "reprice");
  assert.equal(byId["9002"].proposed.max, 13);

  const plan = await engine.call("/api/saas/plugin/temu-pricing/plan", { previewFingerprint: second.preview.fingerprint });
  assert.equal(plan.decisions.length, 2);
  await assert.rejects(engine.call("/api/saas/plugin/temu-pricing/plan", { previewFingerprint: second.preview.fingerprint }), /还在提交/);
  const done = await engine.call("/api/saas/plugin/temu-pricing/result", { jobId: plan.jobId, success: true, result: { appliedIds: ["9001", "9002"], pendingIds: [], unknownIds: [] } });
  assert.equal(done.job.status, "success");

  const records = await engine.call("records.pricing", { range: "today" });
  assert.equal(records.totals.processed, 2);
  assert.equal(records.totals.agree, 1);
  assert.equal(records.totals.reprice, 1);

  const overview = await engine.call("overview", { range: "today" });
  assert.equal(overview.costs.total, 2);
  assert.equal(overview.costs.missingPrice, 0);
  assert.equal(overview.pricing.totals.agree, 1);
});

test("单个 SKU 的进价优先于整件进价；按 SKU 货号导入", async () => {
  const engine = createEngine(memoryStorage());
  await engine.call("rules.save", { ...RULES, pricing: { minProfit: 5, costItems: [] } });
  await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", items: pendingItems() });
  const imported = await engine.call("costs.import", { rows: [{ key: "CAT-RED", price: 30 }, { key: "猫咪杯垫", price: 10 }, { key: "222", price: 2 }, { key: "不存在的货号", price: 3 }] });
  assert.equal(imported.matched, 3);
  assert.deepEqual(imported.unmatched, ["不存在的货号"]);
  const preview = await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", items: pendingItems() });
  const cat = preview.preview.rows.find((row) => row.id === "9001");
  // 红色 30 元（单独填的）、蓝色 10 元（整件价）→ 不同动作，转人工。
  assert.equal(cat.cost.max, 30);
  assert.equal(cat.cost.min, 10);
  assert.equal(cat.status, "mixed_review");
});

test("报活动认得成本表里的商品，没填进价的报不了", async () => {
  const engine = createEngine(memoryStorage());
  await engine.call("rules.save", RULES);
  const activities = [{
    activityKey: "a1", activityType: 1, activityName: "秒杀", products: [
      { productId: "111", productName: "猫咪杯垫", sites: [{ siteId: 100, skcs: [{ extCode: "", skus: [{ skuId: "5001", extCode: "CAT-RED", dailyPrice: 30, suggestPrice: 22 }] }] }] },
      { productId: "333", productName: "新商品", sites: [{ siteId: 100, skcs: [{ skus: [{ skuId: "7001", dailyPrice: 30, suggestPrice: 22 }] }] }] },
    ],
  }];
  await engine.call("costs.save", { changes: [] });
  await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", items: pendingItems() });
  await engine.call("costs.save", { changes: [{ id: "111", price: 10, weight: 100 }] });
  const result = await engine.call("/api/saas/plugin/temu-activity/preview", { mallId: "777", storeName: "店A", activities });
  assert.equal(result.needsRule, false);
  const rows = result.preview.rows;
  const cat = rows.find((row) => row.productName === "猫咪杯垫");
  assert.equal(cat.status, "enroll");
  const fresh = rows.find((row) => row.productName === "新商品");
  assert.notEqual(fresh.status, "enroll");
  assert.match(fresh.reason, /进价/);
  const list = await engine.call("costs.list", {});
  assert.ok(list.rows.some((row) => row.id === "333" && row.seenIn.includes("报活动")));
});

test("流量加速只给填了进价的商品读档位价", async () => {
  const engine = createEngine(memoryStorage());
  await engine.call("rules.save", RULES);
  await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", items: pendingItems() });
  await engine.call("costs.save", { changes: [{ id: "111", price: 10, weight: 100 }] });
  const matched = await engine.call("/api/saas/plugin/temu-flow/match", { mallId: "777", items: [
    { productId: "111", siteId: "100", goodsName: "猫咪杯垫" },
    { productId: "222", siteId: "100", goodsName: "狗狗钥匙扣" },
  ] });
  assert.deepEqual(matched.own, [{ productId: "111", siteId: "100" }]);
  assert.equal(matched.missingCostCount, 1);
  const preview = await engine.call("/api/saas/plugin/temu-flow/preview", { mallId: "777", items: [
    { productId: "111", siteId: "100", goodsName: "猫咪杯垫", skus: [{ skuId: "5001", extCode: "CAT-RED", current: 25, tiers: { 1: 20, 2: 18, 3: 16 } }] },
  ] });
  // 成本 13 + 至少赚 4 = 17，普通档 20 ≥ 17 → 开。
  assert.equal(preview.preview.boostCount, 1);
  const plan = await engine.call("/api/saas/plugin/temu-flow/plan", { previewFingerprint: preview.preview.fingerprint });
  const done = await engine.call("/api/saas/plugin/temu-flow/result", { jobId: plan.jobId, results: plan.items.map((item) => ({ rowId: item.rowId, status: "success" })) });
  assert.equal(done.counts.success, 1);
  const records = await engine.call("records.flow", { days: 7 });
  assert.equal(records.totals.success, 1);
});

test("活动、加速、售后能按北京时间的今天、昨天看", async () => {
  const storage = memoryStorage();
  const engine = createEngine(storage);
  const now = Date.now();
  const beijingNoon = (ago) => new Date(Date.parse(`${new Date(now + 8 * 3600e3).toISOString().slice(0, 10)}T12:00:00+08:00`) - ago * 864e5).toISOString();
  const record = (id, ago, outcome, extra = {}) => ({ id, at: beijingNoon(ago), mallId: "777", storeName: "店A", activityKey: "a1", activityName: "秒杀", profit: 4, outcome, ...extra });
  await storage.set({
    "ops.activity": { records: [record("1", 0, "success"), record("2", 1, "success"), record("3", 1, "failed"), record("4", 6, "success"), record("5", 7, "success")] },
    "ops.flow": { records: [record("1", 1, "success"), record("2", 0, "blocked")] },
    "ops.afterSales": { records: [0, 1, 1].map((ago, n) => ({ id: `S${n}`, parentSn: `P${n}`, mallId: "777", productName: "杯垫", reason: "质量问题", status: "refunded", statusText: "已退款", quantity: 1, appliedAt: beijingNoon(ago) })), syncs: {} },
  });
  const activity = (range) => engine.call("records.activity", { range });
  assert.deepEqual([(await activity("today")).totals.success, (await activity("yesterday")).totals.success, (await activity("7")).totals.success, (await activity("30")).totals.success], [1, 1, 3, 4]);
  const week = await activity("7");
  assert.equal(week.daily.length, 7);
  assert.deepEqual(week.daily[5], { day: week.daily[5].day, success: 1, other: 1 });
  assert.deepEqual(week.byActivity.map((item) => [item.name, item.success, item.other, item.avgProfit]), [["秒杀", 3, 1, 4]]);
  assert.equal((await engine.call("records.flow", { range: "yesterday" })).totals.success, 1);
  assert.equal((await engine.call("afterSales.summary", { range: "yesterday" })).totals.items, 2);
  assert.equal((await engine.call("afterSales.summary", { range: "today" })).totals.items, 1);
  // 前几天挂着的待处理单，看今天时也要列出来。
  const state = (await storage.get(["ops.afterSales"]))["ops.afterSales"];
  state.records[1].status = "pending";
  state.records[1].statusText = "待处理";
  await storage.set({ "ops.afterSales": state });
  const today = await createEngine(storage).call("afterSales.summary", { range: "today" });
  assert.deepEqual([today.records.length, today.pendingRecords.length, today.totals.pending], [1, 1, 1]);
});

test("规则填错会说清楚哪里错", async () => {
  const engine = createEngine(memoryStorage());
  await assert.rejects(engine.call("rules.save", { pricing: { minProfit: "" } }), /至少赚/);
  await assert.rejects(engine.call("rules.save", { pricing: { minProfit: 5, costItems: [{ name: "", kind: "fixed", value: 1 }] } }), /名字/);
  await assert.rejects(engine.call("rules.save", { pricing: { minProfit: 5 }, activity: { mode: "discount", maxDiscount: 12 } }), /几折/);
  const saved = await engine.call("rules.save", { pricing: { minProfit: 5 }, activity: null, flow: null });
  assert.equal(saved.pricing.configured, true);
  assert.equal(saved.activity.configured, false);
});

test("售后同步存下来并关联到成本表商品；备份能导出再导回", async () => {
  const storage = memoryStorage();
  const engine = createEngine(storage);
  await engine.call("rules.save", RULES);
  const saved = await engine.call("/api/saas/plugin/temu-after-sales/result", { mallId: "777", storeName: "店A", items: [
    { id: "AS1", parentSn: "P1", productName: "猫咪杯垫", spuId: "111", skuId: "5001", statusText: "待处理", reason: "质量问题", appliedAt: new Date().toISOString(), quantity: 1 },
  ] });
  assert.equal(saved.saved, 1);
  assert.equal(saved.linked, 1);
  const known = await engine.call("/api/saas/plugin/temu-after-sales/known", { mallId: "777" });
  assert.ok(known.known.AS1);

  const backup = await engine.call("data.export");
  const other = createEngine(memoryStorage());
  const restored = await other.call("data.import", { file: JSON.parse(JSON.stringify(backup)) });
  assert.equal(restored.products, 1);
  const rules = await other.call("rules.get");
  assert.equal(rules.pricing.minProfit, 5);
  await assert.rejects(other.call("data.import", { file: { app: "别的" } }), /备份文件/);
});

const trafficRow = (productId, extra = {}) => ({ productId, siteId: "100", siteName: "美国站", name: `商品${productId}`, exposure: 100, clicks: 0, carts: 0, orders: 0, pieces: 0, expRel: null, ...extra });

test("店铺数据：按流量日报的线挑出该管的商品，出单的进成本表并带上每件赚多少", async () => {
  const engine = createEngine(memoryStorage());
  assert.equal((await engine.call("shop.summary")).ready, false);
  await engine.call("rules.save", RULES);
  await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", storeName: "店A", items: pendingItems() });
  await engine.call("costs.save", { changes: [{ id: "111", price: 10, weight: 100 }, { id: "222", price: 6, weight: 50 }] });
  const preview = await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", storeName: "店A", items: pendingItems() });
  const plan = await engine.call("/api/saas/plugin/temu-pricing/plan", { previewFingerprint: preview.preview.fingerprint });
  await engine.call("/api/saas/plugin/temu-pricing/result", { jobId: plan.jobId, success: true, result: { appliedIds: ["9001", "9002"], pendingIds: [], unknownIds: [] } });

  const saved = await engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us",
    week: { day: "2026-12-16", total: 9, rows: [
      trafficRow("111", { name: "猫咪杯垫", exposure: 900, clicks: 30, carts: 5, orders: 2, pieces: 3, expRel: 0.5 }),
      trafficRow("301", { clicks: 20, carts: 3 }),
      trafficRow("302", { clicks: 19 }),
      trafficRow("303", { exposure: 250, expRel: -0.5 }),
      trafficRow("304", { exposure: 100, expRel: -0.6 }),
      trafficRow("305", { exposure: 300, expRel: 1 }),
      trafficRow("306", { exposure: 0, limited: true }),
      trafficRow("307", { exposure: 0 }),
      trafficRow("308", { clicks: 1, orders: 1 }),
    ] },
    yesterday: { day: "2026-12-16", rows: [trafficRow("111", { exposure: 120, clicks: 4, orders: 1 })] } });
  assert.equal(saved.saved, 9);
  assert.deepEqual(saved.focus, { loss: 0, noOrder: 1, fall: 1, limited: 1, rise: 1, sold: 2 });

  const board = await engine.call("shop.summary", { mallId: "777" });
  assert.equal(board.focus.noOrder.rows[0].productId, "301");
  assert.match(board.focus.noOrder.rows[0].advice, /价格/);
  assert.equal(board.focus.fall.rows[0].productId, "303");
  const cat = board.focus.sold.rows.find((row) => row.productId === "111");
  assert.equal(cat.profit, 12); // Temu 给 25 - 成本 13
  const unknown = board.focus.sold.rows.find((row) => row.productId === "308");
  assert.equal(unknown.profit, null);
  assert.equal(unknown.missingCost, true);
  assert.ok((await engine.call("costs.list", { filter: "missing" })).rows.some((row) => row.id === "308" && row.seenIn.includes("出单")));
  assert.deepEqual(board.trend.map((day) => [day.day, day.orders]), [["2026-12-16", 1]]);
  // 还没存够 7 天：出单涨跌不显示；曝光按 Temu 的环比推。
  assert.equal(board.changes.orders, null);
  assert.ok(Number.isFinite(board.changes.exposure));
  // 有环比的商品只占一小部分曝光时，不拿它冒充全店涨跌。
  await engine.call("/api/saas/plugin/temu-shop/result", { mallId: "888", storeName: "店B", region: "us",
    week: { day: "2026-12-16", total: 2, rows: [trafficRow("1", { exposure: 10, expRel: 3 }), trafficRow("2", { exposure: 5000 })] } });
  assert.equal((await engine.call("shop.summary", { mallId: "888" })).changes.exposure, null);
});

test("店铺数据：存够 7 天后用自己存的数比涨跌，没同步的日子不当成 0", async () => {
  const engine = createEngine(memoryStorage());
  const sync = (day, orders) => engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us",
    week: { day, total: 1, rows: [trafficRow("111", { orders })] }, yesterday: { day, rows: [trafficRow("111", { orders: 1 })] } });
  await sync("2026-12-09", 4);
  await sync("2026-12-16", 6);
  const board = await engine.call("shop.summary");
  assert.equal(board.changes.orders, 0.5);
  assert.equal(board.trend.length, 8);
  assert.equal(board.trend[1].synced, false);
  assert.equal((await engine.call("data.export")).data.shop.daily["2026-12-09"]["777|us"].week.orders, 4);
});

test("店铺数据：今天、昨天、近 30 天分开看，各用各的线；没读到的时段说没读到", async () => {
  const engine = createEngine(memoryStorage());
  const path = "/api/saas/plugin/temu-shop/result";
  const week = { day: "2026-12-17", total: 1, rows: [trafficRow("1", { clicks: 30 })] };
  await engine.call(path, { mallId: "777", storeName: "店A", region: "us", week,
    yesterday: { day: "2026-12-16", rows: [trafficRow("1", { orders: 2, clicks: 8 })] } });
  assert.equal((await engine.call("shop.summary", { period: "today" })).hasPeriod, false);
  await engine.call(path, { mallId: "777", storeName: "店A", region: "us", week,
    yesterday: { day: "2026-12-17", rows: [trafficRow("1", { orders: 3, clicks: 9 }), trafficRow("2", { clicks: 5 }), trafficRow("3", { exposure: 60, expRel: -0.7 })] },
    today: { day: "", rows: [trafficRow("2", { clicks: 5, expRel: -0.9, exposure: 100 }), trafficRow("4", { orders: 1 })] } });
  const yesterday = await engine.call("shop.summary", { period: "yesterday" });
  assert.equal(yesterday.day, "2026-12-17");
  assert.equal(yesterday.totals.orders, 3);
  assert.equal(yesterday.changes.orders, 0.5); // 前一天 2 单
  assert.deepEqual([yesterday.focus.noOrder.total, yesterday.focus.fall.total], [1, 1]);
  const today = await engine.call("shop.summary", { period: "today" });
  assert.equal(today.day, today.today);
  assert.equal(today.totals.orders, 1);
  // 今天没过完：不比涨跌，也不进每天走势。
  assert.deepEqual([today.changes.exposure, today.changes.orders, today.focus.fall.total], [null, null, 0]);
  assert.deepEqual(today.trend.map((day) => [day.day, day.orders]), [["2026-12-16", 2], ["2026-12-17", 3]]);
  // 今天才出单、近 7 天里还没有的，也进成本表。
  assert.ok((await engine.call("costs.list", {})).rows.some((row) => row.id === "4"));
  assert.equal((await engine.call("shop.summary", { period: "month" })).hasPeriod, false);
  // 过了夜，存着的「今天」就不算今天了。
  const { summarizeShop } = require("../extension/core/shop.js");
  const { shop } = (await engine.call("data.export")).data;
  assert.equal(summarizeShop(shop, { period: "today", nowMs: Date.now() + 24 * 3600e3 }).hasPeriod, false);
  assert.equal(summarizeShop(shop, { period: "today" }).hasPeriod, true);
});

test("今天先动这几个：亏本的算上退货和新进价，每类轮着出，新品不催，处理过的先收起来", async () => {
  const engine = createEngine(memoryStorage());
  await engine.call("rules.save", { pricing: { minProfit: 5, costItems: [] }, activity: null, flow: null });
  const order = (id, price) => ({ priceOrderId: `9${id}`, rawPriceOrderId: Number(`9${id}`), times: 0, spuId: id, productName: `商品${id}`, imageUrl: "", skuId: `${id}1`, rawSkuId: Number(`${id}1`), skuCode: "", skuSpec: "", supplierPrice: 50, suggestSupplyPrice: price, siteId: "100", siteName: "美国站" });
  const items = [order("101", 30), order("102", 30), order("103", 30)];
  const path = "/api/saas/plugin/temu-pricing";
  await engine.call(`${path}/preview`, { mallId: "777", storeName: "店A", items });
  await engine.call("costs.save", { changes: ["101", "102", "103"].map((id) => ({ id, price: 20 })) });
  const { preview } = await engine.call(`${path}/preview`, { mallId: "777", storeName: "店A", items });
  const plan = await engine.call(`${path}/plan`, { previewFingerprint: preview.fingerprint });
  await engine.call(`${path}/result`, { jobId: plan.jobId, success: true, result: { appliedIds: ["9101", "9102", "9103"], pendingIds: [], unknownIds: [] } });
  // 101 卖了 20 件退了 8 件：赚 10 减 30×40% = 亏 2。102 进价后来涨到 33：亏 3。103 没事，赚 10。
  await engine.call("/api/saas/plugin/temu-after-sales/result", { mallId: "777", storeName: "店A", items: [{ id: "S1", parentSn: "P1", productName: "商品101", spuId: "101", statusText: "已退款", reason: "质量问题", appliedAt: new Date().toISOString(), quantity: 8 }] });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await engine.call("costs.save", { changes: [{ id: "102", price: 33 }] });
  const day = 864e5;
  const week = [
    trafficRow("101", { name: "商品101", clicks: 30, orders: 5 }), trafficRow("102", { name: "商品102", clicks: 30, orders: 2 }), trafficRow("103", { name: "商品103", orders: 3 }),
    trafficRow("201", { clicks: 40, carts: 5 }), trafficRow("202", { clicks: 60 }), trafficRow("203", { clicks: 90, listedAt: Date.now() - 3 * day }),
    trafficRow("204", { exposure: 100, expRel: -0.9, limited: true }), trafficRow("205", { exposure: 1, orders: 1 }),
  ];
  await engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us", week: { day: "2026-12-17", total: 8, rows: week },
    month: { day: "2026-12-17", rows: [trafficRow("101", { name: "商品101", orders: 20 }), trafficRow("102", { name: "商品102", orders: 9 })] } });
  const todo = await engine.call("shop.todo");
  // 卖得越多亏得越多：101 亏 2×5 排在 102 亏 3×2 前面；同一个商品几条毛病并成一条；刚上 3 天的 203 不催。
  assert.deepEqual(todo.rows.map((row) => [row.productId, row.kinds]), [["101", ["loss"]], ["204", ["limited", "fall"]], ["201", ["cart"]], ["202", ["click"]], ["102", ["loss"]]]);
  const [first] = todo.rows;
  assert.deepEqual([first.profit, first.returnLoss], [-2, 12]);
  assert.match(first.reasons[0], /亏 ¥2\.00，按核价算，扣了退货/);
  assert.match(first.advice, /退货太多/);
  assert.match(todo.rows[4].advice, /提价/);
  assert.equal(todo.rows[4].profit, -3);
  assert.equal(todo.missingCost, 1);
  assert.equal((await engine.call("shop.summary")).focus.loss.total, 2);
  // 亏本的商品单独分析时，不能夸它是好苗子、劝加流量。
  const { compare } = await import("../dashboard/src/ask.ts");
  const about = async (id) => (await compare(engine.call, "product", { period: "7", mallId: "", keys: [`777:${id}:100`] })).answer;
  assert.match(await about("101"), /卖一件亏一件.*先别加流量.*先看买家为什么退/);
  assert.match(await about("102"), /先提价，提不了就下架/);
  assert.ok(!/亏一件/.test(await about("103")));
  // 说清至少卖多少才不亏：按这个价卖，扣完退货正好是 0。
  // 101 成本 20、成交 30、退货率四成：20 ÷ 0.6。
  assert.equal(first.breakEven, 33.34);
  for (const row of [first, todo.rows[4]]) {
    assert.ok(row.breakEven > 0);
    assert.match(await about(row.productId), new RegExp(`大概要卖到 ¥${String(row.breakEven).replace(".", "\\.")}`));
  }
  // 处理过的收起来；又出了别的毛病还会再出来；能拿回来。
  await engine.call("shop.done", { key: first.key, kinds: first.kinds });
  await engine.call("shop.done", { key: todo.rows[1].key, kinds: ["limited"] });
  const left = await engine.call("shop.todo");
  assert.deepEqual([left.rows.map((row) => row.productId), left.aside], [["102", "204", "201", "202"], 1]);
  const { todoShop } = require("../extension/core/shop.js");
  assert.equal(todoShop((await engine.call("data.export")).data.shop, { nowMs: Date.now() + 8 * day }).aside, 0);
  await engine.call("shop.done", {});
  assert.equal((await engine.call("shop.todo")).total, 5);
});

test("新品跳过：报活动要先读过店铺数据才分得出；加速直接看清单里的上架时间；不填天数就不管", async () => {
  const engine = createEngine(memoryStorage());
  const blank = await engine.call("rules.get");
  assert.deepEqual([blank.activity.newDays, blank.flow.newDays], [14, 14]);
  await assert.rejects(engine.call("rules.save", { ...RULES, activity: { ...RULES.activity, newDays: 99 } }), /新品天数/);
  await engine.call("rules.save", { ...RULES, activity: { ...RULES.activity, newDays: 14 }, flow: { ...RULES.flow, newDays: 14 } });
  await engine.call("/api/saas/plugin/temu-pricing/preview", { mallId: "777", items: pendingItems() });
  await engine.call("costs.save", { changes: [{ id: "111", price: 10, weight: 100 }, { id: "222", price: 6, weight: 50 }] });
  const product = (productId, productName, skuId) => ({ productId, productName, sites: [{ siteId: 100, skcs: [{ extCode: "", skus: [{ skuId, extCode: "", dailyPrice: 30, suggestPrice: 22 }] }] }] });
  // 狗狗钥匙扣在活动里的编号和商品流量页的对不上，靠一样的名字认。
  const activities = [{ activityKey: "a1", activityType: 1, activityName: "秒杀", products: [product("111", "猫咪杯垫", "5001"), product("999", "狗狗钥匙扣", "6001")] }];
  const read = async () => (await engine.call("/api/saas/plugin/temu-activity/preview", { mallId: "777", storeName: "店A", activities })).preview;
  const before = await read();
  assert.deepEqual([before.needShop, before.newCount, before.rows.map((row) => row.status)], [true, 0, ["blocked", "blocked"]]);
  assert.match(before.rows[0].reason, /同步店铺数据/);
  const sync = (age) => engine.call("/api/saas/plugin/temu-shop/result", { mallId: "777", storeName: "店A", region: "us", week: { day: "2026-12-17", total: 2, rows: [
    trafficRow("111", { name: "猫咪杯垫", listedAt: Date.now() - 100 * 864e5 }), trafficRow("222", { name: "狗狗钥匙扣", exposure: 0, listedAt: Date.now() - age * 864e5 })] } });
  await sync(5);
  const after = await read();
  assert.deepEqual([after.needShop, after.newCount], [false, 1]);
  const row = (name) => after.rows.find((item) => item.productName === name);
  assert.equal(row("猫咪杯垫").status, "enroll");
  assert.match(row("狗狗钥匙扣").reason, /新品，上架才 5 天/);
  await sync(20);
  assert.equal((await read()).newCount, 0);

  const flow = { mallId: "777", items: [{ productId: "111", siteId: "100", goodsName: "猫咪杯垫", listedAt: Date.now() - 3 * 864e5 }, { productId: "222", siteId: "100", goodsName: "狗狗钥匙扣", listedAt: Date.now() - 30 * 864e5 }] };
  const matched = await engine.call("/api/saas/plugin/temu-flow/match", flow);
  assert.deepEqual([matched.newCount, matched.own.map((item) => item.productId)], [1, ["222"]]);
  // 以前存的规则没有这一项：照旧，新老一起做。
  await engine.call("rules.save", RULES);
  assert.equal((await engine.call("rules.get")).flow.newDays, 0);
  assert.equal((await engine.call("/api/saas/plugin/temu-flow/match", flow)).newCount, 0);
});
