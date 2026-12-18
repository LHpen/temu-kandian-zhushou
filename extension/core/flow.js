(function () {
// Temu 自动流量加速：开流量加速要把供货价降到档位价（普通 / 高级 / 超级三档）。
// 插件在 Temu「商品流量」页读到没在加速的商品和每档的供货价，交给这里按客户的成本和利润要求判断：
// 每个 SKU 的档位价都不低于保底价（每件成本 + 至少赚）才开，否则不开。客户在小窗里看过、点确认后，插件才去 Temu 开启。
// 提交前会复查一遍档位价；成本表里没有的商品不开。
const { createHash } = typeof module !== "undefined" && module.exports ? require("./shim.js") : globalThis.OpsShim;

const FLOW_PREVIEW_POLICY_VERSION = "flow-cost-floor-v1";
const FLOW_RECORD_LIMIT = 2000;
const FLOW_LEVELS = { 1: "普通加速", 2: "高级加速", 3: "超级加速" };
// 开了但 Temu 没确认的，这段时间内不再拿出来，防止重复开。
const UNVERIFIED_HOLD_MS = 24 * 60 * 60 * 1000;

function cleanText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function money(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Number(number.toFixed(2)) : fallback;
}

function positiveMoney(value) {
  const number = money(value, 0);
  return number > 0 ? number : 0;
}

function normalizeFlowRule(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const level = Math.trunc(Number(source.level));
  const days = Math.trunc(Number(source.days));
  return {
    configured: source.configured === true,
    minProfit: Math.max(0, Math.min(10000, money(source.minProfit, 0))),
    level: FLOW_LEVELS[level] ? level : 1,
    days: days >= 1 && days <= 30 ? days : 7,
    autoRenew: source.autoRenew === true,
    // 上架不满这么多天的新品先不开；0 是新老一起开。
    newDays: Math.max(0, Math.min(60, Math.trunc(Number(source.newDays)) || 0)),
  };
}

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

function rangeOf(values = []) {
  const list = values.map((value) => money(value, Number.NaN)).filter(Number.isFinite);
  if (!list.length) return { min: 0, max: 0 };
  return { min: Math.min(...list), max: Math.max(...list) };
}

function flowKey(mallId, productId, siteId) {
  return `${cleanText(mallId)}:${cleanText(productId)}:${cleanText(siteId)}`;
}

// 开过的（成功的在加速期内、没确认的 1 天内）不再拿出来。Temu 列表里正在加速的插件本来就会先去掉，这里再挡一次。
function heldFlows(records = [], nowMs = Date.now()) {
  const held = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || !["success", "unverified"].includes(record.outcome)) continue;
    const atMs = Date.parse(record.at || "");
    if (!Number.isFinite(atMs)) continue;
    const until = record.outcome === "success"
      ? atMs + Math.max(1, Number(record.days) || 1) * 24 * 60 * 60 * 1000
      : atMs + UNVERIFIED_HOLD_MS;
    if (until > nowMs) held.add(flowKey(record.mallId, record.productId, record.siteId));
  }
  return held;
}

// 第一步：插件读到的流量列表里，哪些是成本表里有的商品（只给这些读档位价，少打 Temu 接口）。
function matchFlowProducts({ items = [], products = [], records = [], mallId = "", helpers, nowMs = Date.now() } = {}) {
  const { findLocalProduct } = helpers;
  const held = heldFlows(records, nowMs);
  const own = [];
  let notOwnCount = 0;
  let heldCount = 0;
  const cache = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const productId = cleanText(item?.productId);
    const siteId = cleanText(item?.siteId);
    if (!productId || !siteId) continue;
    if (held.has(flowKey(mallId, productId, siteId))) {
      heldCount += 1;
      continue;
    }
    if (!cache.has(productId)) {
      cache.set(productId, Boolean(findLocalProduct([{ spuId: productId, productName: item.goodsName }], products)));
    }
    if (cache.get(productId)) own.push({ productId, siteId });
    else notOwnCount += 1;
  }
  return { own, notOwnCount, heldCount };
}

// 一个商品能不能开：选定档位下每个 SKU 的档位价都要有、而且不低于这个 SKU 的保底价。
function evaluateFlowProduct({ item, local, rule, costs, helpers }) {
  const { findLocalSkuRow, collectedSupplyPrice, skuPackageWeightGrams, skuCostBreakdown, costsNeedWeight } = helpers;
  const skus = Array.isArray(item.skus) ? item.skus : [];
  const blocked = (reason, extra = {}) => ({ status: "blocked", reason, skuFloors: {}, ...extra });
  if (cleanText(item.unavailableReason)) return blocked(cleanText(item.unavailableReason).slice(0, 120));
  if (!skus.length) return blocked("Temu 没给档位价");
  const rows = Array.isArray(local?.rows) ? local.rows : [];
  // 对不上 SKU 时按这个商品最贵的那个成本算（宁可少开，不亏钱）。
  const costOfRow = (row) => {
    const supply = collectedSupplyPrice(local, row);
    if (!supply) return 0;
    const weight = skuPackageWeightGrams(local, row);
    if (costsNeedWeight(costs) && !weight) return 0;
    return skuCostBreakdown(supply, weight, costs).totalCost;
  };
  const fallbackCost = rows.length ? Math.max(0, ...rows.map(costOfRow)) : costOfRow(null);
  const skuFloors = {};
  const costsList = [];
  const tierPrices = [];
  const currentPrices = [];
  const profits = [];
  for (const sku of skus) {
    const tier = positiveMoney(sku?.tiers?.[rule.level]);
    if (!tier) return blocked(`有 SKU 没有${FLOW_LEVELS[rule.level]}档位价`);
    const row = findLocalSkuRow(local, { skuId: sku.skuId, skuCode: sku.extCode });
    const cost = (row && costOfRow(row)) || fallbackCost;
    if (!cost) return blocked("缺进价或重量，去中控台「商品成本」填");
    const floor = money(cost + rule.minProfit);
    if (tier < floor) {
      return blocked(`加速后供货价 ¥${tier.toFixed(2)} 低于保底价 ¥${floor.toFixed(2)}`, {
        cost: rangeOf([cost]), tier: rangeOf([tier]), current: rangeOf(skus.map((entry) => entry?.current)),
      });
    }
    skuFloors[cleanText(sku.skuId)] = Math.round(floor * 100);
    costsList.push(cost);
    tierPrices.push(tier);
    currentPrices.push(positiveMoney(sku.current));
    profits.push(money(tier - cost));
  }
  return {
    status: "boost",
    reason: `${FLOW_LEVELS[rule.level]}后每件还赚 ¥${Math.min(...profits).toFixed(2)} 起`,
    skuFloors,
    cost: rangeOf(costsList),
    tier: rangeOf(tierPrices),
    current: rangeOf(currentPrices.filter(Boolean)),
    profit: rangeOf(profits),
  };
}

// 第二步：带档位价的商品 → 预览（给客户看）+ 计划（确认后插件照着开）。
// items: [{ productId, siteId, siteName, goodsName, imageUrl, unavailableReason, skus: [{ skuId, extCode, current, tiers: { 1, 2, 3 } }] }]，价格单位元。
function buildFlowPreview({
  items = [],
  products = [],
  costs = {},
  rule: rawRule = {},
  mallId = "",
  storeName = "",
  records = [],
  helpers,
  nowMs = Date.now(),
} = {}) {
  const rule = normalizeFlowRule(rawRule);
  const { findLocalProduct } = helpers;
  const held = heldFlows(records, nowMs);
  const rows = [];
  const plans = [];
  let notOwnCount = 0;
  let heldCount = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const productId = cleanText(item?.productId);
    const siteId = cleanText(item?.siteId);
    if (!/^\d+$/.test(productId) || !/^\d+$/.test(siteId)) continue;
    if (held.has(flowKey(mallId, productId, siteId))) {
      heldCount += 1;
      continue;
    }
    const local = findLocalProduct([{ spuId: productId, productName: item.goodsName }], products);
    if (!local) {
      notOwnCount += 1;
      continue;
    }
    // 各站点头程运费不同，按这个站点的头程算成本。
    const siteCosts = typeof helpers.costsForSite === "function" ? helpers.costsForSite(costs, siteId) : costs;
    const result = evaluateFlowProduct({ item, local, rule, costs: siteCosts, helpers });
    const rowId = `${productId}:${siteId}`;
    rows.push({
      id: rowId,
      productId,
      siteId,
      siteName: cleanText(item.siteName).slice(0, 40),
      localProductId: cleanText(local.id),
      productName: cleanText(item.goodsName || local.title || local.name).slice(0, 200),
      imageUrl: cleanText(item.imageUrl),
      skuCount: Array.isArray(item.skus) ? item.skus.length : 0,
      status: result.status,
      reason: result.reason,
      cost: result.cost || { min: 0, max: 0 },
      tier: result.tier || { min: 0, max: 0 },
      current: result.current || { min: 0, max: 0 },
      profit: result.profit || { min: 0, max: 0 },
    });
    if (result.status === "boost") {
      plans.push({ rowId, productId, siteId, skuFloors: result.skuFloors });
    }
  }
  rows.sort((left, right) => (left.status === "boost" ? 0 : 1) - (right.status === "boost" ? 0 : 1));
  const preview = {
    policyVersion: FLOW_PREVIEW_POLICY_VERSION,
    createdAt: new Date(nowMs).toISOString(),
    mallId: cleanText(mallId),
    storeName: cleanText(storeName),
    rule,
    boostCount: plans.length,
    blockedCount: rows.length - plans.length,
    notOwnCount,
    heldCount,
    rows,
    plans,
  };
  preview.fingerprint = fingerprint({
    policy: FLOW_PREVIEW_POLICY_VERSION,
    mallId: preview.mallId,
    rule,
    plans,
  });
  return preview;
}

// 确认后插件要发给 Temu 的内容：每个商品一条开启请求，带上每个 SKU 的保底价（分），插件提交前会再读一次档位价核对。
function flowSubmissionItems(preview) {
  const rule = normalizeFlowRule(preview?.rule);
  return (Array.isArray(preview?.plans) ? preview.plans : []).map((plan) => ({
    rowId: plan.rowId,
    productId: plan.productId,
    siteId: plan.siteId,
    level: rule.level,
    skuFloorsFen: plan.skuFloors,
    body: {
      productId: plan.productId,
      siteId: plan.siteId,
      increaseFlowDays: rule.days,
      increaseFlowLevel: rule.level,
      isAutoRenew: rule.autoRenew,
      maxSwitch: false,
    },
  }));
}

// results: [{ rowId, status: success | blocked | failed | unverified, error }]
function buildFlowRecords({ preview, results = [], submittedAt = new Date().toISOString() } = {}) {
  const rule = normalizeFlowRule(preview?.rule);
  const rowsById = new Map((preview?.rows || []).map((row) => [row.id, row]));
  const records = [];
  for (const result of Array.isArray(results) ? results : []) {
    const row = rowsById.get(cleanText(result?.rowId));
    if (!row || !["success", "blocked", "failed", "unverified"].includes(result.status)) continue;
    records.push({
      id: `${submittedAt}:${row.id}`,
      at: submittedAt,
      mallId: cleanText(preview.mallId),
      storeName: cleanText(preview.storeName),
      productId: row.productId,
      siteId: row.siteId,
      siteName: row.siteName,
      localProductId: row.localProductId,
      productName: row.productName,
      imageUrl: row.imageUrl,
      level: rule.level,
      days: rule.days,
      autoRenew: rule.autoRenew,
      tier: row.tier.min,
      tierMax: row.tier.max,
      current: row.current.min,
      cost: row.cost.min,
      profit: row.profit.min,
      outcome: result.status,
      error: cleanText(result.error).slice(0, 200),
    });
  }
  return records;
}

function mergeFlowRecords(existing = [], added = []) {
  const seen = new Set();
  const merged = [];
  for (const record of [...added, ...(Array.isArray(existing) ? existing : [])]) {
    if (!record?.id || seen.has(record.id)) continue;
    seen.add(record.id);
    merged.push(record);
    if (merged.length >= FLOW_RECORD_LIMIT) break;
  }
  return merged;
}

// inRange：中控台按自然日选时段时由引擎传进来；不传就按最近 days 天。
function summarizeFlowRecords(records = [], { days = 30, mallId = "", nowMs = Date.now(), inRange = null } = {}) {
  const windowDays = Math.max(1, Math.min(365, Math.floor(Number(days) || 30)));
  const since = nowMs - windowDays * 24 * 60 * 60 * 1000;
  const list = (Array.isArray(records) ? records : [])
    .filter((record) => (inRange ? inRange(record.at) : Date.parse(record.at || "") >= since))
    .filter((record) => !mallId || record.mallId === mallId);
  const count = (outcome) => list.filter((record) => record.outcome === outcome).length;
  const success = list.filter((record) => record.outcome === "success");
  const stores = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    if (record?.mallId && !stores.has(record.mallId)) stores.set(record.mallId, record.storeName || record.mallId);
  }
  return {
    days: windowDays,
    totals: {
      success: success.length,
      blocked: count("blocked"),
      failed: count("failed"),
      unverified: count("unverified"),
      avgProfit: success.length ? money(success.reduce((sum, record) => sum + Number(record.profit || 0), 0) / success.length) : 0,
    },
    stores: [...stores.entries()].map(([id, name]) => ({ mallId: id, storeName: name })),
    records: list.slice(0, 300),
  };
}

const api = {
  FLOW_LEVELS,
  FLOW_PREVIEW_POLICY_VERSION,
  FLOW_RECORD_LIMIT,
  buildFlowPreview,
  buildFlowRecords,
  evaluateFlowProduct,
  flowSubmissionItems,
  heldFlows,
  matchFlowProducts,
  mergeFlowRecords,
  normalizeFlowRule,
  summarizeFlowRecords,
};

if (typeof module !== "undefined" && module.exports) module.exports = api;
else globalThis.OpsFlow = api;
})();
