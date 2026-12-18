(function () {
"use strict";

// 自动运营「售后」：读 Temu 卖家后台，只看数据，不替客户同意或拒绝退款。
// 插件把读到的售后单整理成统一的样子交回来，这里负责去重合并、归类（原因、状态）、按时间段汇总。
// 存在 user.temuPricing.afterSales：{ records: [...], syncs: { [mallId]: { storeName, syncedAt, from, to, count } } }。

const DAY_MS = 24 * 60 * 60 * 1000;
const AFTER_SALE_RECORD_LIMIT = 5000;
const AFTER_SALE_ITEM_LIMIT = 3000;
const TOP_PRODUCT_LIMIT = 15;
const NO_COUNTRY = "没写国家";
const LIST_LIMIT = 300;

const cleanText = (value) => String(value ?? "").trim();
const money = (value) => Math.round(Number(value || 0) * 100) / 100;
const round1 = (value) => Math.round(Number(value || 0) * 10) / 10;

// 北京时间的自然日（和总览一致）。
function localDay(iso = "") {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  return new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// Temu 给的时间有毫秒数、秒数、文字几种，统一成 ISO。
function toIso(value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "number" || /^\d{10,13}$/.test(String(value))) {
    const number = Number(value);
    const ms = number < 1e12 ? number * 1000 : number;
    const date = new Date(ms);
    return Number.isFinite(date.getTime()) ? date.toISOString() : "";
  }
  const text = cleanText(value);
  // Temu 售后页给的是“2026年12月13日 3:39”，按北京时间。
  const chinese = text.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (chinese) {
    const [, y, mo, d, h = "0", mi = "0", sec = "0"] = chinese;
    return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h) - 8, Number(mi), Number(sec))).toISOString();
  }
  // “2026-12-14 10:20:30” 这种没带时区的按北京时间。
  const plain = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(text) ? `${text.replace(" ", "T")}+08:00` : text;
  const time = Date.parse(plain);
  return Number.isFinite(time) ? new Date(time).toISOString() : "";
}

// 退款原因归成几大类，看哪类最多。顺序有讲究：“发错货”先算与描述不符，不算物流。
const REASON_GROUPS = [
  // “平台取消”是还没发货就被平台取消的单，不算商品问题，单独看。
  ["订单取消", /平台取消|取消订单|订单取消|未发货|超时未发/],
  // Temu 原话“没有给出理由”“派送失败”“商品送达太晚”“风格不如预期”都很常见，单独认出来，不落进“其他”。
  ["没写原因", /没有给出理由|未给出理由|未填写原因|没有填写原因/],
  ["物流问题", /派送失败|送达太晚|到货太晚|送货太晚|还没有收到|没有收到包裹/],
  ["与描述不符", /不如预期|不符合预期|风格|少件|不符|描述|图片|色差|颜色|款式|材质|发错|错发|少发|漏发|不一致|假货|not as described|wrong item|different/i],
  ["质量问题", /质量|缺陷|状况不佳|外观不佳|破损|损坏|缺少配件|缺配件|瑕疵|坏了|故障|不工作|无法使用|做工|开线|掉色|defect|damaged|broken|quality|not work/i],
  ["尺码不合适", /尺码|尺寸|大小|太大|太小|偏大|偏小|不合身|size|fit/i],
  ["物流问题", /物流|未收到|没收到|丢件|丢失|延迟|配送|运输|包裹|快递|not received|delivery|lost|late/i],
  ["不想要了", /不想要|不喜欢|拍错|多拍|买错|改变主意|无理由|不需要|不再需要|未批准购买|未经授权|changed my mind|no longer|ordered by mistake/i],
];

function reasonGroup(reason) {
  const text = cleanText(reason);
  if (!text) return "其他";
  for (const [name, pattern] of REASON_GROUPS) if (pattern.test(text)) return name;
  return "其他";
}

// 状态只分四种给客户看：待处理（要客户动手的）、处理中、已退款、已关闭。
function statusGroup(statusText) {
  const text = cleanText(statusText);
  if (!text) return "processing";
  if (/关闭|取消|撤销|撤回|驳回|拒绝|失败|closed|cancel|reject/i.test(text)) return "closed";
  if (/退款成功|已退款|退款完成|已完成|完成|成功|refunded|completed|success/i.test(text)) return "refunded";
  if (/待(商家|卖家|您|你)?(处理|审核|确认|同意|回复|举证|收货)|待处理|待审核|需处理|pending|to be processed|awaiting seller/i.test(text)) return "pending";
  return "processing";
}

function normalizeAfterSaleItem(item = {}, { mallId = "", storeName = "" } = {}) {
  const id = cleanText(item.id || item.afterSalesId || item.afterSaleSn).slice(0, 80);
  if (!id) return null;
  const reason = cleanText(item.reason).slice(0, 200);
  const statusText = cleanText(item.statusText || item.status).slice(0, 60);
  // 有的售后单 Temu 不给申请时间，用退款时间补，不然时间段里算不进去。
  const appliedAt = toIso(item.appliedAt) || toIso(item.refundedAt);
  const quantity = Math.max(0, Math.trunc(Number(item.quantity) || 0));
  return {
    id,
    mallId: cleanText(item.mallId || mallId).slice(0, 40),
    storeName: cleanText(item.storeName || storeName).slice(0, 80),
    parentSn: cleanText(item.parentSn).slice(0, 80),
    orderSn: cleanText(item.orderSn).slice(0, 80),
    productName: cleanText(item.productName).slice(0, 200),
    imageUrl: /^https?:\/\//i.test(cleanText(item.imageUrl)) ? cleanText(item.imageUrl).slice(0, 500) : "",
    spuId: cleanText(item.spuId).slice(0, 40),
    skuId: cleanText(item.skuId).slice(0, 40),
    skuCode: cleanText(item.skuCode).slice(0, 80),
    skuText: cleanText(item.skuText).slice(0, 120),
    siteName: cleanText(item.siteName).slice(0, 40),
    quantity,
    refundAmount: Math.max(0, money(item.refundAmount)),
    currency: cleanText(item.currency).slice(0, 8).toUpperCase(),
    // 金额要读 Temu 售后详情才有；没读到的下次同步再补，合并时不拿 0 盖掉已读到的。
    amountRead: item.amountRead === true,
    typeText: cleanText(item.typeText).slice(0, 20),
    reason,
    reasonGroup: reasonGroup(reason),
    statusText,
    status: statusGroup(statusText),
    appliedAt,
    refundedAt: toIso(item.refundedAt),
    updatedAt: toIso(item.updatedAt) || appliedAt,
    localProductId: cleanText(item.localProductId).slice(0, 80),
  };
}

function normalizeAfterSalesState(value) {
  const current = value && typeof value === "object" ? value : {};
  const records = Array.isArray(current.records) ? current.records.filter((record) => record && record.id).slice(0, AFTER_SALE_RECORD_LIMIT) : [];
  const syncs = current.syncs && typeof current.syncs === "object" && !Array.isArray(current.syncs) ? current.syncs : {};
  return { records, syncs };
}

const recordKey = (record) => `${record.mallId}:${record.id}`;

// 同一张售后单再读到就用新的（状态会变），但之前对上的商品留着。
function mergeAfterSaleRecords(existing = [], added = []) {
  const previous = new Map((Array.isArray(existing) ? existing : []).map((record) => [recordKey(record), record]));
  const merged = new Map();
  for (const record of added) {
    const old = previous.get(recordKey(record));
    const next = { ...record };
    if (old?.localProductId && !next.localProductId) next.localProductId = old.localProductId;
    if (old?.amountRead && !next.amountRead) Object.assign(next, { refundAmount: old.refundAmount, currency: old.currency, amountRead: true });
    merged.set(recordKey(record), next);
  }
  for (const record of Array.isArray(existing) ? existing : []) {
    if (!merged.has(recordKey(record))) merged.set(recordKey(record), record);
  }
  return [...merged.values()]
    .sort((a, b) => (Date.parse(b.appliedAt) || 0) - (Date.parse(a.appliedAt) || 0))
    .slice(0, AFTER_SALE_RECORD_LIMIT);
}

// 按某个值数件数，从多到少，最多 limit 个。
// 件数按买家退的数量算（一行可以退 2 件），原因、国家、商品、规格都用同一个口径，加起来对得上。
const qty = (record) => Math.max(1, Math.trunc(Number(record.quantity) || 1));
const sumQty = (list) => list.reduce((sum, record) => sum + qty(record), 0);
// 退款金额按币种分开加（美国站美元、欧区欧元），不混着加。
function amountsOf(list) {
  const map = new Map();
  for (const record of list) {
    if (record.status !== "refunded" || !record.amountRead) continue;
    const currency = record.currency || "CNY";
    map.set(currency, (map.get(currency) || 0) + Number(record.refundAmount || 0));
  }
  return [...map.entries()].map(([currency, amount]) => ({ currency, amount: money(amount) })).sort((a, b) => b.amount - a.amount);
}
function tallyTop(list, pick, limit) {
  const counts = new Map();
  for (const record of list) {
    const key = pick(record);
    if (key) counts.set(key, (counts.get(key) || 0) + qty(record));
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([name, count]) => ({ name, count }));
}
const countryOf = (record) => record.siteName || NO_COUNTRY;

// country / reason：客户在页面上点了某个国家或原因，整页都只看这一部分（哪些国家退、为什么退、哪个商品因为什么退得多）。
function summarizeAfterSales(state, { days = 30, mallId = "", country = "", reason = "", nowMs: realNow = Date.now(), shiftDays = 0 } = {}) {
  // shiftDays：看昨天时整段往前挪一天。
  const nowMs = realNow - shiftDays * DAY_MS;
  const normalized = normalizeAfterSalesState(state);
  const syncs = normalized.syncs;
  // 归类规则会补，已存的单按现在的规则重新归一次。
  const records = normalized.records.map((record) => ({ ...record, reasonGroup: reasonGroup(record.reason) }));
  const windowDays = Math.max(1, Math.min(180, Math.floor(Number(days) || 30)));
  const today = localDay(new Date(nowMs).toISOString());
  const from = localDay(new Date(nowMs - (windowDays - 1) * DAY_MS).toISOString());
  const inMall = (record) => !mallId || record.mallId === mallId;
  const ranged = records.filter((record) => inMall(record) && localDay(record.appliedAt) >= from && localDay(record.appliedAt) <= today);
  // 下拉里的国家和原因按没筛之前的算，筛了以后还能换。
  const countries = tallyTop(ranged, countryOf, 50);
  const reasonNames = tallyTop(ranged, (record) => record.reasonGroup, 20);
  const pickCountry = cleanText(country);
  const pickReason = cleanText(reason);
  const list = ranged.filter((record) => (!pickCountry || countryOf(record) === pickCountry) && (!pickReason || record.reasonGroup === pickReason));

  const refunded = list.filter((record) => record.status === "refunded");
  // 不同站点币种不一样（美国站是美元），分币种加，不混着加。人民币或单数最多的币种当主数。
  const byCurrency = new Map();
  for (const record of refunded) {
    // 金额还没读到的（一次同步最多读 300 单详情）不算进总金额，下面单独提示几单没读到。
    if (!record.amountRead) continue;
    const currency = record.currency || "CNY";
    const entry = byCurrency.get(currency) || { currency, amount: 0, count: 0 };
    entry.amount += Number(record.refundAmount || 0);
    entry.count += 1;
    byCurrency.set(currency, entry);
  }
  const amounts = [...byCurrency.values()].map((entry) => ({ ...entry, amount: money(entry.amount) })).sort((a, b) => b.count - a.count);
  const main = amounts[0] || { currency: "", amount: 0 };
  // 一张售后单可以退好几件：单数按售后单算，原因和商品按件算。
  const tickets = new Set(list.map((record) => `${record.mallId}:${record.parentSn || record.id}`));
  const totals = {
    count: tickets.size,
    items: sumQty(list),
    refundAmount: main.amount,
    amounts,
    // 待处理不分时间段：只要还挂着就要提醒。
    pending: new Set(records.filter((record) => inMall(record) && record.status === "pending").map((record) => record.parentSn || record.id)).size,
    refunded: new Set(refunded.map((record) => record.parentSn || record.id)).size,
    closed: new Set(list.filter((record) => record.status === "closed").map((record) => record.parentSn || record.id)).size,
    products: new Set(list.map((record) => record.localProductId || record.spuId || record.productName).filter(Boolean)).size,
    currency: main.currency,
    // 退款金额还没读到的已退款单（下次同步补）。
    amountMissing: refunded.filter((record) => !record.amountRead).length,
  };

  const totalQty = sumQty(list);
  const reasons = new Map();
  for (const record of list) {
    const entry = reasons.get(record.reasonGroup) || { name: record.reasonGroup, count: 0, amount: 0 };
    entry.count += qty(record);
    if (record.status === "refunded" && (record.currency || "CNY") === (main.currency || "CNY")) entry.amount += Number(record.refundAmount || 0);
    reasons.set(record.reasonGroup, entry);
  }
  const byReason = [...reasons.values()]
    .map((entry) => {
      const rows = list.filter((record) => record.reasonGroup === entry.name);
      return {
        ...entry,
        amount: money(entry.amount),
        share: totalQty ? round1((entry.count / totalQty) * 100) : 0,
        // 买家原话（Temu 给的原因），同一类里具体是哪几种。
        details: tallyTop(rows, (record) => record.reason, 4),
        products: tallyTop(rows, (record) => record.productName, 3),
        countries: tallyTop(rows, countryOf, 3),
      };
    })
    .sort((a, b) => b.count - a.count);

  const countryMap = new Map();
  for (const record of list) {
    const name = countryOf(record);
    const entry = countryMap.get(name) || { name, count: 0, rows: [] };
    entry.count += qty(record);
    entry.rows.push(record);
    countryMap.set(name, entry);
  }
  const byCountry = [...countryMap.values()]
    .sort((a, b) => b.count - a.count)
    .map(({ rows, ...entry }) => ({
      ...entry,
      amounts: amountsOf(rows),
      tickets: new Set(rows.map((record) => record.parentSn || record.id)).size,
      share: totalQty ? round1((entry.count / totalQty) * 100) : 0,
      reasons: tallyTop(rows, (record) => record.reasonGroup, 3),
      products: tallyTop(rows, (record) => record.productName, 2),
    }));

  const products = new Map();
  for (const record of list) {
    const key = record.localProductId || (record.spuId ? `spu:${record.spuId}` : `name:${record.productName}`);
    const entry = products.get(key) || {
      key,
      productName: record.productName,
      imageUrl: record.imageUrl,
      localProductId: record.localProductId,
      spuId: record.spuId,
      count: 0,
      amount: 0,
      reasons: new Map(),
      rows: [],
    };
    entry.count += qty(record);
    if (record.status === "refunded" && (record.currency || "CNY") === (main.currency || "CNY")) entry.amount += Number(record.refundAmount || 0);
    entry.reasons.set(record.reasonGroup, (entry.reasons.get(record.reasonGroup) || 0) + qty(record));
    entry.rows.push(record);
    if (!entry.imageUrl && record.imageUrl) entry.imageUrl = record.imageUrl;
    products.set(key, entry);
  }
  const byProduct = [...products.values()]
    .sort((a, b) => b.count - a.count || b.amount - a.amount)
    .slice(0, TOP_PRODUCT_LIMIT)
    .map(({ reasons: tally, rows, ...entry }) => {
      // 每个原因分开列：退了几件、占这个商品退款的几成、买家原话是哪几种。
      const reasonList = [...tally.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({
        name,
        count,
        share: round1((count / entry.count) * 100),
        details: tallyTop(rows.filter((record) => record.reasonGroup === name), (record) => record.reason, 3),
      }));
      return {
        ...entry,
        amount: money(entry.amount),
        amounts: amountsOf(rows),
        tickets: new Set(rows.map((record) => record.parentSn || record.id)).size,
        quantity: entry.count,
        topReason: reasonList[0]?.name || "其他",
        // 这个商品为什么退：分类占比、买家原话、哪些国家、哪个规格退得多。
        reasons: reasonList,
        details: tallyTop(rows, (record) => record.reason, 3),
        countries: tallyTop(rows, countryOf, 3),
        skus: tallyTop(rows, (record) => record.skuText, 3),
      };
    });

  const trend = [];
  const trendIndex = new Map();
  for (let offset = windowDays - 1; offset >= 0; offset -= 1) {
    const day = localDay(new Date(nowMs - offset * DAY_MS).toISOString());
    const entry = { day, count: 0, amount: 0 };
    trend.push(entry);
    trendIndex.set(day, entry);
  }
  for (const record of list) {
    const entry = trendIndex.get(localDay(record.appliedAt));
    if (!entry) continue;
    entry.count += qty(record);
    if (record.status === "refunded" && (record.currency || "CNY") === (main.currency || "CNY")) entry.amount = money(entry.amount + Number(record.refundAmount || 0));
  }

  const stores = new Map();
  for (const record of records) if (record.mallId && !stores.has(record.mallId)) stores.set(record.mallId, record.storeName || record.mallId);
  for (const [id, sync] of Object.entries(syncs)) if (!stores.has(id)) stores.set(id, cleanText(sync?.storeName) || id);
  const lastSync = Object.entries(syncs)
    .filter(([id]) => !mallId || id === mallId)
    .map(([id, sync]) => ({ mallId: id, storeName: cleanText(sync?.storeName) || id, syncedAt: cleanText(sync?.syncedAt), count: Math.max(0, Number(sync?.count) || 0) }))
    .sort((a, b) => (Date.parse(b.syncedAt) || 0) - (Date.parse(a.syncedAt) || 0));

  return {
    days: windowDays,
    from,
    to: today,
    totals,
    filter: { country: pickCountry, reason: pickReason },
    countries,
    reasonNames,
    byReason,
    byCountry,
    byProduct,
    trend,
    stores: [...stores.entries()].map(([id, name]) => ({ mallId: id, storeName: name })),
    syncs: lastSync,
    records: list.slice(0, LIST_LIMIT),
    // 还没处理的不分时段全列出来，免得只看今天时漏掉前几天挂着的。
    pendingRecords: records.filter((record) => inMall(record) && record.status === "pending").slice(0, LIST_LIMIT),
  };
}

// 插件同步前先问：这家店哪些售后单已经读过金额、状态是什么，没变的就不再读详情。
function knownAfterSales(state, mallId) {
  const known = {};
  for (const record of normalizeAfterSalesState(state).records) {
    if (record.mallId !== mallId) continue;
    known[record.id] = { statusText: record.statusText, amountRead: record.amountRead === true };
  }
  return known;
}

function pendingAfterSalesCount(state) {
  return new Set(normalizeAfterSalesState(state).records.filter((record) => record.status === "pending").map((record) => `${record.mallId}:${record.parentSn || record.id}`)).size;
}

const api = {
  AFTER_SALE_ITEM_LIMIT,
  AFTER_SALE_RECORD_LIMIT,
  knownAfterSales,
  mergeAfterSaleRecords,
  normalizeAfterSaleItem,
  normalizeAfterSalesState,
  pendingAfterSalesCount,
  reasonGroup,
  statusGroup,
  summarizeAfterSales,
};

if (typeof module !== "undefined" && module.exports) module.exports = api;
else globalThis.OpsAfterSales = api;
})();
