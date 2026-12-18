// 店铺数据：把 Temu「商品流量」页今天、昨天、近 7 天、近 30 天的曝光、点击、加购、出单存下来，
// 给中控台看板用：店铺漏斗、今天该管的商品、每天走势。只读 Temu，不改任何东西。
// 判断线是按实际经营经验定的。
(function () {
"use strict";

const PERIODS = ["today", "yesterday", "week", "month"];
// clickNoOrder 有点击没出单的点击下限；cartNoPay 加购到这个数还没付款先看价格；
// riseMin 涨得快的曝光下限（至少翻倍）；fallPrevMin 掉得多的上一期曝光下限（至少掉一半）。
// 近 7 天的线按经营经验定；昨天、近 30 天按天数放小放大，可以再调。
// 今天还没过完，和昨天整天比一定是跌的，所以今天不挑涨跌。
const RULES = {
  today: { clickNoOrder: 5, cartNoPay: 2 },
  yesterday: { clickNoOrder: 5, cartNoPay: 2, riseMin: 100, fallPrevMin: 150 },
  week: { clickNoOrder: 20, cartNoPay: 3, riseMin: 300, fallPrevMin: 500 },
  month: { clickNoOrder: 60, cartNoPay: 10, riseMin: 1000, fallPrevMin: 2000 },
};
const RISE_RATE = 1;
const FALL_RATE = -0.5;
const PERIOD_DAYS = { yesterday: 1, week: 7, month: 30 };
const DAILY_KEEP_DAYS = 90;
// 近 7 天每个商品的数另存一份，下次拿来比上一期；只留两周多，每次最多存曝光最高的这么多个（出过单的都存）。
const HISTORY_DAYS = 14;
const HISTORY_TOP = 300;
// 上一期那天正好没更新时，往前再找几天。
const BEFORE_SLACK = 3;
const ROW_LIMIT = 20000;
const LIST_TOP = 20;
// 一次最多挑几个商品来比，再多侧栏里看不清。
const PICK_LIMIT = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
// 新品：上架时间另存一份（没曝光的新品不在上面的清单里），报活动时靠它认新品；最多认到上架 60 天。
const NEW_KEEP_DAYS = 60;
// 上架不满这么多天的，点击多没出单先不催着改（刚上架的商品本来就少出单）。
const NEW_DAYS = 14;
// 店铺数据超过这么久没读，新上的商品就不认得了。
const FRESH_MS = DAY_MS;
// 近 30 天卖不到这么多件，退一两件算不出退货率，先不扣。
const RETURN_MIN_SOLD = 10;
// 点了「处理了」的商品，这么多天内不再提醒。
const DONE_DAYS = 7;

const cleanText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const plain = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
const count = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};
const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(cleanText(value));
// Temu 的「昨天」按北京时间算，每天上午才出前一天的数。
const beijingDay = (ms) => new Date(ms + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
const addDays = (day, days) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

function normalizeRow(raw) {
  const productId = cleanText(raw?.productId);
  const siteId = cleanText(raw?.siteId);
  if (!/^\d+$/.test(productId) || !/^\d+$/.test(siteId)) return null;
  // 环比 = 近 7 天 / 前 7 天 - 1；Temu 没给就是空，不能当 0。
  const rel = raw.expRel === "" || raw.expRel == null ? null : Number(raw.expRel);
  return {
    productId,
    siteId,
    siteName: cleanText(raw.siteName).slice(0, 40),
    name: cleanText(raw.name).slice(0, 200),
    imageUrl: cleanText(raw.imageUrl).slice(0, 500),
    exposure: count(raw.exposure),
    clicks: count(raw.clicks),
    carts: count(raw.carts),
    orders: count(raw.orders),
    pieces: count(raw.pieces),
    expRel: Number.isFinite(rel) ? rel : null,
    onSale: raw.onSale !== false,
    limited: Boolean(raw.limited),
    listedAt: count(raw.listedAt),
  };
}

const sumRows = (rows) => rows.reduce((sum, row) => ({
  exposure: sum.exposure + count(row.exposure),
  clicks: sum.clicks + count(row.clicks),
  carts: sum.carts + count(row.carts),
  orders: sum.orders + count(row.orders),
}), { exposure: 0, clicks: 0, carts: 0, orders: 0 });

// 存一次同步。periods = { week: { day, total, rows }, yesterday, today, month }，没读到的时段不传，留着上次的。
// 同一家店不同地区的后台（美国、欧洲）商品分开列，按 店 + 地区 各存一份。
function saveShopSync(state, { mallId, storeName = "", region = "", periods = {}, syncedAt = new Date().toISOString() }) {
  const key = `${cleanText(mallId)}|${cleanText(region) || "us"}`;
  const old = plain(plain(state.shops)[key]);
  const shop = { mallId: cleanText(mallId), storeName: cleanText(storeName).slice(0, 80), syncedAt, periods: { ...plain(old.periods) } };
  const daily = plain(state.daily);
  let week = [];
  for (const name of PERIODS) {
    const data = plain(periods[name]);
    if (!Array.isArray(data.rows)) continue;
    const rows = data.rows.slice(0, ROW_LIMIT).map(normalizeRow).filter(Boolean);
    const day = name === "today" ? beijingDay(Date.parse(syncedAt)) : isDay(data.day) ? cleanText(data.day) : "";
    shop.periods[name] = {
      syncedAt,
      day,
      total: Math.max(count(data.total), rows.length),
      // 一点曝光都没有、也没被限流的商品看板用不上，不存，省地方。
      rows: rows.filter((row) => row.exposure || row.clicks || row.orders || row.limited),
    };
    if (name === "week") week = rows;
    // 今天的数没过完，不进每天走势。
    if (day && name !== "today") daily[day] = { ...plain(daily[day]), [key]: { ...plain(plain(daily[day])[key]), [name]: sumRows(rows) } };
  }
  state.shops = { ...plain(state.shops), [key]: shop };
  const now = Date.parse(syncedAt);
  state.listed = { ...plain(state.listed), [key]: { mallId: shop.mallId, syncedAt, items: Object.fromEntries(week.filter((row) => row.listedAt && now - row.listedAt < NEW_KEEP_DAYS * DAY_MS).map((row) => [row.productId, { at: row.listedAt, name: row.name }])) } };
  const history = plain(state.history);
  const weekDay = plain(shop.periods.week).day;
  if (week.length && weekDay) {
    const kept = [...week].sort((a, b) => b.exposure - a.exposure).filter((row, index) => row.orders || (row.exposure && index < HISTORY_TOP));
    history[weekDay] = { ...plain(history[weekDay]), [key]: Object.fromEntries(kept.map((row) => [`${row.productId}:${row.siteId}`, { exposure: row.exposure, clicks: row.clicks, carts: row.carts, orders: row.orders, name: row.name.slice(0, 40) }])) };
    const last = Object.keys(history).sort().pop();
    for (const day of Object.keys(history)) if (day < addDays(last, -HISTORY_DAYS)) delete history[day];
  }
  state.history = history;
  const newest = Object.keys(daily).sort().pop();
  const oldest = newest ? addDays(newest, -DAILY_KEEP_DAYS) : "";
  for (const day of Object.keys(daily)) if (day < oldest) delete daily[day];
  state.daily = daily;
  return { saved: week.length, orders: sumRows(week).orders };
}

// 报活动前认新品：编号对不上时按一样的名字认。ready 是假，说明太久没读店铺数据，分不出新老。
function newProducts(state, { mallId, days, nowMs = Date.now() }) {
  const kept = Object.values(plain(state.listed)).filter((item) => item.mallId === cleanText(mallId));
  const ready = kept.some((item) => nowMs - Date.parse(item.syncedAt) < FRESH_MS);
  const byName = new Map();
  for (const item of kept) for (const row of Object.values(item.items)) byName.set(row.name, Math.max(byName.get(row.name) || 0, row.at));
  const listedDays = (productId, name) => {
    const at = Math.max(0, ...kept.map((item) => item.items[cleanText(productId)]?.at || 0)) || byName.get(cleanText(name)) || 0;
    return at ? Math.max(0, Math.floor((nowMs - at) / DAY_MS)) : null;
  };
  return { ready, listedDays, isNew: (productId, name) => { const age = listedDays(productId, name); return age != null && age < days; } };
}

const previousExposure = (row) => (row.expRel == null || row.expRel <= -1 ? null : row.exposure / (1 + row.expRel));

// 现在卖一件赚多少：取还有效的、最近一次成交的价（同意的核价、没结束的活动、没到期的加速）。
function currentProfits({ pricing = [], activity = [], flow = [], nowMs = Date.now() } = {}) {
  const latest = new Map();
  const add = (record, from, price) => {
    const at = Date.parse(record.at || "");
    if (!record.localProductId || !Number.isFinite(at) || !Number.isFinite(Number(record.profit))) return;
    const key = `${record.mallId}:${record.localProductId}`;
    if (!latest.has(key) || latest.get(key).at < at) latest.set(key, { at, profit: Number(record.profit), from, cost: count(record.cost), price: count(price) });
  };
  for (const record of pricing) if (record.action === "agree" && record.outcome === "applied") add(record, "核价", record.reviewPrice);
  for (const record of activity) if (record.outcome === "success" && !(Number(record.endMs) > 0 && Number(record.endMs) < nowMs)) add(record, "活动价", record.price);
  for (const record of flow) {
    const until = Date.parse(record.at || "") + count(record.days) * DAY_MS;
    if (record.outcome === "success" && (record.autoRenew || until > nowMs)) add(record, "加速价", record.tier);
  }
  return latest;
}

// 近 30 天每个商品退了几件（退款成功的）。对得上成本表的按它认，对不上的按名字一样认。
function countReturns(records = [], nowMs = Date.now()) {
  const returns = new Map();
  const add = (key, record) => returns.set(key, (returns.get(key) || 0) + (count(record.quantity) || 1));
  for (const record of records) {
    if (record.status !== "refunded" || !(Date.parse(record.appliedAt) >= nowMs - 30 * DAY_MS)) continue;
    if (record.localProductId) add(`${record.mallId}:${record.localProductId}`, record);
    add(`${record.mallId}|${cleanText(record.productName)}`, record);
  }
  return returns;
}

// 卖一件大概赚多少：成交价减现在的成本，再扣掉退货。成交以后改过进价或规则的，按新成本重算。
// 退一件按货款全退、货收不回来算，所以是往少里估；卖得太少、没读过近 30 天的不扣。
function earnings(state, { profits, returns = new Map() }) {
  const sold = new Map();
  if (returns.size) {
    for (const shop of Object.values(plain(state.shops))) for (const row of plain(plain(shop.periods).month).rows || []) {
      const key = `${shop.mallId}:${row.productId}`;
      sold.set(key, (sold.get(key) || 0) + Math.max(count(row.orders), count(row.pieces)));
    }
  }
  return (mallId, row, product) => {
    const productKey = product?.localProductId ? `${mallId}:${product.localProductId}` : "";
    const deal = productKey ? profits.get(productKey) : null;
    const none = { productKey, profit: null, profitFrom: "", returnLoss: 0, breakEven: null, missingCost: Boolean(product?.missingCost), cost: product?.cost || 0 };
    if (!deal) return none;
    const changed = Date.parse(product.costAt || "") > deal.at && count(product.unitCost) && deal.cost;
    const profit = deal.profit + (changed ? deal.cost - product.unitCost : 0);
    const pieces = sold.get(`${mallId}:${row.productId}`) || 0;
    const returned = returns.get(productKey) ?? returns.get(`${mallId}|${cleanText(row.name)}`) ?? 0;
    const returnRate = pieces >= RETURN_MIN_SOLD ? Math.min(1, returned / pieces) : 0;
    const returnLoss = returnRate * deal.price;
    // 至少卖多少才不亏：卖得越贵退货赔得也越多，所以是除不是加。
    const unit = changed ? product.unitCost : count(deal.cost);
    const breakEven = unit && returnRate < 1 ? Math.ceil(Number((unit / (1 - returnRate) * 100).toFixed(4))) / 100 : null;
    const round = (value) => Math.round(value * 100) / 100;
    return { ...none, profit: round(profit - returnLoss), profitFrom: deal.from, returnLoss: round(returnLoss), breakEven };
  };
}

// 该管的商品怎么挑：看板的清单和「今天先动这几个」用同一套线。
const MATCH = {
  loss: (item) => item.onSale && item.profit != null && item.profit < 0,
  noOrder: (item, rule) => item.clicks >= rule.clickNoOrder && !item.orders,
  fall: (item, rule) => rule.fallPrevMin && item.prevExposure >= rule.fallPrevMin && item.expRel <= FALL_RATE,
  limited: (item) => item.limited,
  rise: (item, rule) => rule.riseMin && item.exposure >= rule.riseMin && item.expRel != null && item.expRel >= RISE_RATE,
  sold: (item) => item.orders > 0,
};
const ORDER = {
  // 卖得越多亏得越多，排前面。
  loss: (a, b) => a.profit * Math.max(1, a.orders) - b.profit * Math.max(1, b.orders),
  noOrder: (a, b) => b.clicks - a.clicks,
  fall: (a, b) => (b.prevExposure - b.exposure) - (a.prevExposure - a.exposure),
  limited: (a, b) => b.exposure - a.exposure,
  rise: (a, b) => b.expRel - a.expRel,
  sold: (a, b) => b.orders - a.orders || b.exposure - a.exposure,
};
const ADVICE = {
  loss: (item) => (item.returnLoss && item.profit + item.returnLoss >= 0 ? "退货太多，把赚的都赔进去了，先看买家为什么退"
    : { 活动价: "活动价亏了，去 Temu 活动里看能不能退出", 加速价: "加速价亏了，去商品流量页看能不能停" }[item.profitFrom] || "去提价，提不了就下架"),
  noOrder: (item, rule) => (item.carts >= rule.cartNoPay ? "加购的人不少，没付款，先看价格" : "点进来没买，看主图、详情和价格"),
  limited: () => "Temu 标了流量受限，去后台看原因",
  fall: (item) => (item.onSale ? "看是不是活动、加速或广告停了，还是被限流" : "Temu 上现在没在售，先看是不是下架了"),
  rise: (item, rule) => (item.profit != null && item.profit < 0 ? "卖一件亏一件，先提价，别再加流量" : item.orders ? "正在起量，盯住库存" : item.clicks >= rule.clickNoOrder ? "有流量没成交，先看价格" : "刚起来，主图和价格先别动"),
  sold: (item) => (item.missingCost ? "出单了还没填进价，不知道赚不赚" : item.profit != null && item.profit < 0 ? "卖一件亏一件，去提价或下架" : ""),
};

// productOf(row) → { localProductId, missingCost, cost 进价, unitCost 每件成本, costAt 成本什么时候改的 }，由引擎按成本表对。
function summarizeShop(state, { mallId = "", period: wanted = "week", profits = new Map(), returns = new Map(), productOf = () => null, withItems = false, nowMs = Date.now() } = {}) {
  const all = Object.entries(plain(state.shops));
  const stores = [...new Map(all.map(([, shop]) => [shop.mallId, { mallId: shop.mallId, storeName: shop.storeName || shop.mallId }])).values()];
  const mine = all.filter(([, shop]) => !mallId || shop.mallId === mallId);
  if (!mine.length) return { ready: false, stores };
  const period = PERIODS.includes(wanted) ? wanted : "week";
  const rule = RULES[period];
  const today = beijingDay(nowMs);
  // 存着的「今天」过了夜就不是今天的了，当没读过，免得把昨天半天的数说成今天的。
  const current = (shop) => { const data = plain(shop.periods)[period]; return data && !(period === "today" && data.day !== today) ? data : null; };
  const picked = mine.map(([key, shop]) => [key, shop, current(shop)]).filter(([, , data]) => data);

  const earn = earnings(state, { profits, returns });
  const items = picked.flatMap(([, shop, data]) => data.rows.map((row) => {
    return {
      ...row,
      ...earn(shop.mallId, row, productOf(row)),
      key: `${shop.mallId}:${row.productId}:${row.siteId}`,
      mallId: shop.mallId,
      storeName: shop.storeName,
      prevExposure: previousExposure(row) == null ? null : Math.round(previousExposure(row)),
      listedDays: row.listedAt ? Math.max(0, Math.floor((nowMs - row.listedAt) / DAY_MS)) : null,
    };
  }));
  const totals = sumRows(items);

  // 涨跌：先拿自己存的上一期（昨天比前天、近 7 天比前 7 天）比；没存到时，曝光用 Temu 每个商品给的环比推，其他的先不显示。
  const daily = plain(state.daily);
  const changeOf = (name) => {
    let now = 0;
    let before = 0;
    for (const [key, , data] of picked) {
      const current = plain(plain(daily[data.day])[key])[period];
      const old = data.day && PERIOD_DAYS[period] ? plain(plain(daily[addDays(data.day, -PERIOD_DAYS[period])])[key])[period] : null;
      if (!current || !old) return null;
      now += count(current[name]);
      before += count(old[name]);
    }
    return before ? now / before - 1 : null;
  };
  const changes = Object.fromEntries(["exposure", "clicks", "carts", "orders"].map((name) => [name, changeOf(name)]));
  if (changes.exposure == null && period !== "today") {
    const known = items.filter((item) => previousExposure(item) != null);
    const before = known.reduce((sum, item) => sum + previousExposure(item), 0);
    const now = known.reduce((sum, item) => sum + item.exposure, 0);
    // 有环比的商品占不到一半曝光时，推出来的总涨跌不可信，不显示。
    changes.exposure = before && now >= totals.exposure / 2 ? now / before - 1 : null;
  }

  const focus = Object.fromEntries(Object.keys(MATCH).map((name) => {
    const rows = items.filter((item) => MATCH[name](item, rule)).sort(ORDER[name]);
    return [name, { total: rows.length, rows: rows.slice(0, LIST_TOP).map((item) => ({ ...item, advice: ADVICE[name](item, rule) })) }];
  }));

  // 每天走势：从第一天有数的日子连到最后一天，没同步的日子空着（null），不当成 0。
  const keys = mine.map(([key]) => key);
  const known = Object.keys(daily).filter((day) => keys.some((key) => plain(daily[day])[key]?.yesterday)).sort();
  const trend = [];
  if (known.length) {
    const last = known[known.length - 1];
    const first = known[0] > addDays(last, -29) ? known[0] : addDays(last, -29);
    for (let day = first; day <= last; day = addDays(day, 1)) {
      const parts = keys.map((key) => plain(daily[day])[key]?.yesterday).filter(Boolean);
      trend.push({ day, synced: parts.length > 0, ...sumRows(parts) });
    }
  }

  return {
    ready: true,
    period,
    // 这个时段一次都没读到过：看板提示去更新，不显示一排 0。
    hasPeriod: picked.length > 0,
    stores,
    syncedAt: (picked.length ? picked.map(([, , data]) => data.syncedAt) : mine.map(([, shop]) => shop.syncedAt)).sort()[0] || "",
    day: picked.map(([, , data]) => data.day).filter(Boolean).sort()[0] || "",
    today,
    yesterday: addDays(today, -1),
    exposedTotal: items.filter((item) => item.exposure > 0).length,
    // 多少商品走到哪一步：全部、有曝光、有人点、有人加购、出过单。
    counts: {
      all: picked.reduce((sum, [, , data]) => sum + count(data.total), 0),
      exposure: items.filter((item) => item.exposure > 0).length,
      clicks: items.filter((item) => item.clicks > 0).length,
      carts: items.filter((item) => item.carts > 0).length,
      orders: items.filter((item) => item.orders > 0).length,
    },
    totals,
    changes,
    focus,
    trend,
    rule,
    ...(withItems ? { items } : {}),
  };
}

// 今天先动这几个：卖家打开只想知道今天该动哪个商品、为什么、怎么动。
// 固定看近 7 天，不跟时段走。每类轮着出一个，免得一类占满；同一个商品只出一次，别的毛病写在后面。
const HURRY = [
  ["loss", (item) => `卖一件大概亏 ¥${Math.abs(item.profit).toFixed(2)}，按${item.profitFrom}算${item.returnLoss ? "，扣了退货" : ""}`],
  ["limited", () => "被限流"],
  ["fall", (item) => `曝光从 ${Math.round(item.prevExposure)} 掉到 ${item.exposure}`],
  ["cart", (item) => `${item.carts} 人加购，一单没出`],
  ["click", (item) => `${item.clicks} 次点击，一单没出`],
];
function todoShop(state, { nowMs = Date.now(), ...options } = {}) {
  const summary = summarizeShop(state, { ...options, period: "week", withItems: true, nowMs });
  if (!summary.ready) return { ready: false, stores: summary.stores, rows: [], aside: 0 };
  const { items, rule } = summary;
  const test = {
    ...MATCH,
    cart: (item) => MATCH.noOrder(item, rule) && item.carts >= rule.cartNoPay,
    click: (item) => MATCH.noOrder(item, rule) && item.carts < rule.cartNoPay && !(item.listedDays != null && item.listedDays < NEW_DAYS),
  };
  const done = plain(state.done);
  const aside = new Set();
  const lists = HURRY.map(([kind, why]) => items.filter((item) => test[kind](item, rule)).filter((item) => {
    const mark = plain(done[item.key]);
    const hidden = (mark.kinds || []).includes(kind) && nowMs - Date.parse(mark.at) < DONE_DAYS * DAY_MS;
    if (hidden) aside.add(item.key);
    return !hidden;
  }).sort(ORDER[kind] || ORDER.noOrder).map((item) => ({ item, kind, why: why(item) })));
  const rows = new Map();
  for (let turn = 0; lists.some((list) => turn < list.length); turn += 1) {
    for (const list of lists) {
      const found = list[turn];
      if (found && !rows.has(found.item.key)) rows.set(found.item.key, { ...found.item, kinds: [], reasons: [] });
    }
  }
  // 原因按要紧程度写，怎么动只说最要紧的那一条。
  for (const list of lists) for (const { item, kind, why } of list) {
    const row = rows.get(item.key);
    row.kinds.push(kind);
    row.reasons.push(why);
    row.advice ||= ADVICE[kind === "cart" || kind === "click" ? "noOrder" : kind](item, rule);
  }
  return {
    ready: true, stores: summary.stores, day: summary.day, today: summary.today, syncedAt: summary.syncedAt, totals: summary.totals, changes: summary.changes,
    total: rows.size, rows: [...rows.values()].slice(0, LIST_TOP),
    aside: [...aside].filter((key) => !rows.has(key)).length,
    missingCost: summary.items.filter((item) => item.orders > 0 && item.missingCost).length,
  };
}
// 「处理了」先放一边；又出了别的毛病还会再提醒。不给 key 就是全拿回来。
function markDone(state, { key = "", kinds = [], nowMs = Date.now() } = {}) {
  const kept = Object.entries(plain(state.done)).filter(([, mark]) => nowMs - Date.parse(mark.at) < DONE_DAYS * DAY_MS);
  state.done = key ? { ...Object.fromEntries(kept), [cleanText(key)]: { at: new Date(nowMs).toISOString(), kinds: kinds.map(cleanText) } } : {};
}

// 本来该有 expected 次、实际 got 次，是不是少得不像碰巧：差出两倍的正常波动才算。
const clearlyLow = (got, expected) => expected > 0 && expected - got >= 2 * Math.sqrt(expected);

// 对比（问数据是用来分析对比的，不是问今天出几单）：
// 和上一期比、哪些商品在拖、和全店平均比、卖得动的和卖不动的比、做过加速活动的和没做的比、几个店比。
function compareShop(state, { activity = [], flow = [], ...options } = {}) {
  const summary = summarizeShop(state, { ...options, withItems: true });
  if (!summary.ready || !summary.hasPeriod) return { ready: summary.ready, hasPeriod: false, stores: summary.stores };
  const { items, totals, period, rule } = summary;
  const days = PERIOD_DAYS[period] || 0;
  const shops = Object.entries(plain(state.shops)).filter(([, shop]) => (!options.mallId || shop.mallId === options.mallId) && plain(shop.periods)[period]);
  // 每家店都要找到同样隔了这么久的那一期，缺一家就不比，免得拿两家比一家。
  const past = (read) => {
    if (!days) return null;
    for (let gap = 0; gap <= BEFORE_SLACK; gap += 1) {
      const found = shops.map(([key, shop]) => { const day = shop.periods[period].day; return day ? read(addDays(day, -days - gap), key) : null; });
      if (found.every(Boolean)) return { found, day: summary.day ? addDays(summary.day, -days - gap) : "" };
    }
    return null;
  };
  const oldTotals = past((day, key) => plain(plain(plain(state.daily)[day])[key])[period]);
  const oldRows = period === "week" ? past((day, key) => plain(plain(state.history)[day])[key]) : null;

  // 哪些商品在拖、哪些在拉：存过上一期就比出单，没存过用 Temu 给的曝光环比。
  let metric = "exposure";
  let moved = items.filter((item) => item.prevExposure != null).map((item) => ({ ...item, before: item.prevExposure, now: item.exposure }));
  if (oldRows) {
    const old = new Map(shops.flatMap(([key, shop], index) => Object.entries(oldRows.found[index]).map(([id, row]) => [`${shop.mallId}:${id}`, { ...row, key, mallId: shop.mallId }])));
    const byOrders = items.map((item) => ({ ...item, before: count(old.get(item.key)?.orders), now: item.orders }));
    // 上一期出过单、这一期连曝光都没了的，Temu 不再给，也要算进来。
    const here = new Set(items.map((item) => item.key));
    for (const [id, row] of old) if (row.orders && !here.has(id)) byOrders.push({ key: id, productId: id.split(":")[1], mallId: row.mallId, name: row.name, imageUrl: "", exposure: 0, clicks: 0, carts: 0, orders: 0, gone: true, before: row.orders, now: 0 });
    if (byOrders.some((item) => item.before !== item.now)) { metric = "orders"; moved = byOrders; }
  }
  const gap = (item) => item.now - item.before;
  const down = moved.filter((item) => gap(item) < 0).sort((a, b) => gap(a) - gap(b));
  const up = moved.filter((item) => gap(item) > 0).sort((a, b) => gap(b) - gap(a));
  const sumGap = (list) => Math.abs(list.reduce((sum, item) => sum + gap(item), 0));

  // 和全店平均比：看的人够多才算，差三成以上才列，按少掉的点击（单）排。
  const average = { click: totals.exposure ? totals.clicks / totals.exposure : 0, cart: totals.clicks ? totals.carts / totals.clicks : 0, buy: totals.clicks ? totals.orders / totals.clicks : 0 };
  // ranked：没有明显低的时候，把看的人够多的按比率从低到高给几个，也能接着看。
  // 少掉的不到 least（单量太少，差零点几单）时说明不了什么，不列。
  const below = (whole, part, min, mean, least, sure = () => true) => {
    const enough = items.filter((item) => item[whole] >= min).map((item) => ({ ...item, rate: item[part] / item[whole], lost: item[whole] * mean - item[part] }));
    const low = enough.filter((item) => item.rate < mean * 0.7 && item.lost >= least && sure(item[part], item[whole] * mean)).sort((a, b) => b.lost - a.lost);
    return { total: low.length, rows: low.slice(0, 10), ranked: enough.sort((a, b) => a.rate - b.rate).slice(0, 10) };
  };
  // 点击率不定死曝光多少才算（不然 434 次曝光 1 次点击这种会漏掉）：按全店水平该有几次点击，少得不像碰巧就列。
  const lowClick = below("exposure", "clicks", average.click ? Math.ceil(4 / average.click) : 100, average.click, 3, clearlyLow);
  const lowBuy = below("clicks", "orders", rule.clickNoOrder, average.buy, 1);

  // 这一期里开始加速、报上活动的商品，和一直没做过的比。更早就开着的两边都不算。
  const started = (records) => {
    const to = summary.day;
    const from = to && days ? addDays(to, 1 - days) : "";
    const fresh = new Set();
    const earlier = new Set();
    const any = new Set();
    for (const record of records) {
      if (record.outcome !== "success" || !record.localProductId || !Number.isFinite(Date.parse(record.at || ""))) continue;
      const key = `${record.mallId}:${record.localProductId}`;
      const day = beijingDay(Date.parse(record.at));
      // 一个多月以前做过的早就结束了，当没做过。
      if (from && day < addDays(from, -30)) continue;
      any.add(key);
      if (from && day < from) earlier.add(key);
      else if (from && day <= to) fresh.add(key);
    }
    return { fresh: new Set([...fresh].filter((key) => !earlier.has(key))), any };
  };
  const flowed = started(flow);
  const joined = started(activity);
  const helped = (item) => flowed.any.has(item.productKey) || joined.any.has(item.productKey);
  const group = (list) => ({ count: list.length, before: Math.round(list.reduce((sum, item) => sum + item.prevExposure, 0)), now: list.reduce((sum, item) => sum + item.exposure, 0) });
  const known = items.filter((item) => item.prevExposure != null);
  const rest = group(known.filter((item) => !helped(item)));
  const did = ({ fresh }) => group(known.filter((item) => fresh.has(item.productKey)));

  // 卖得动的和有人点、没卖出去的比。
  const profile = (list) => {
    const sum = sumRows(list);
    return {
      count: list.length,
      exposure: list.length ? sum.exposure / list.length : 0,
      click: sum.exposure ? sum.clicks / sum.exposure : 0,
      cart: sum.clicks ? sum.carts / sum.clicks : 0,
      buy: sum.clicks ? sum.orders / sum.clicks : 0,
      helped: list.length ? list.filter(helped).length / list.length : 0,
    };
  };
  return {
    ready: true, hasPeriod: true, period, days, day: summary.day, yesterday: summary.yesterday, stores: summary.stores, totals, changes: summary.changes, average,
    before: oldTotals ? { day: oldTotals.day, totals: sumRows(oldTotals.found) } : null,
    movers: { metric, day: metric === "orders" ? oldRows.day : "", down: down.slice(0, 10), up: up.slice(0, 10), lost: sumGap(down), gained: sumGap(up) },
    lowClick,
    lowBuy,
    sold: profile(items.filter((item) => item.orders > 0)),
    unsold: profile(items.filter((item) => !item.orders && item.clicks > 0)),
    effect: { flow: did(flowed), activity: did(joined), rest, helped: profile(items.filter((item) => helped(item))), plain: profile(items.filter((item) => !helped(item))) },
    byStore: summary.stores.map((store) => ({ ...store, ...sumRows(items.filter((item) => item.mallId === store.mallId)) })).sort((a, b) => b.orders - a.orders || b.exposure - a.exposure),
  };
}

// 单看一个或几个商品：这个时段的数、全店平均、上一期、插件给它做过什么、退过几件。
// keys 是「店铺:商品编号:站点」。
function pickProducts(state, { keys = [], pricing = [], activity = [], flow = [], afterSales = [], nowMs = Date.now(), ...options } = {}) {
  const summary = summarizeShop(state, { ...options, mallId: "", withItems: true, nowMs });
  if (!summary.ready || !summary.hasPeriod) return { ready: summary.ready, hasPeriod: false, stores: summary.stores, products: [] };
  const { items, period, rule } = summary;
  const days = PERIOD_DAYS[period] || 0;
  const history = plain(state.history);
  const earn = earnings(state, { profits: options.profits || new Map(), returns: options.returns });
  const productOf = options.productOf || (() => null);
  const products = [...new Set(keys.map(cleanText))].slice(0, PICK_LIMIT).map((key) => {
    const [mallId, productId, siteId] = key.split(":");
    const id = `${productId}:${siteId}`;
    const shops = Object.entries(plain(state.shops)).filter(([, shop]) => shop.mallId === mallId);
    const rowIn = (shop, name) => (plain(plain(shop.periods)[name]).rows || []).find((row) => row.productId === productId && row.siteId === siteId);
    // 商品在哪个地区的后台里：先按现在存着的找，没有再翻以前存的。
    const home = shops.find(([, shop]) => PERIODS.some((name) => rowIn(shop, name))) || shops.find(([shopKey]) => Object.values(history).some((day) => plain(day[shopKey])[id]));
    if (!home) return null;
    const [shopKey, shop] = home;
    let item = items.find((row) => row.key === key);
    if (!item) {
      // 这个时段没有曝光，Temu 就不给它的数：名字和图从别的时段拿，数都是 0。
      const known = PERIODS.map((name) => rowIn(shop, name)).find(Boolean) || Object.values(history).map((day) => plain(day[shopKey])[id]).filter(Boolean).pop();
      const row = { productId, siteId, name: known.name };
      item = {
        ...normalizeRow({ productId, siteId, name: known.name, imageUrl: known.imageUrl, siteName: known.siteName, onSale: known.onSale, limited: known.limited }),
        key, mallId, storeName: shop.storeName, prevExposure: null, listedDays: null, gone: true,
        ...earn(mallId, row, productOf(row)),
      };
    }
    const mates = items.filter((row) => row.mallId === mallId);
    const sum = sumRows(mates);
    const day = plain(plain(shop.periods)[period]).day || "";
    let before = null;
    let beforeDay = "";
    if (period === "week" && day) {
      for (let gap = 0; gap <= BEFORE_SLACK && !beforeDay; gap += 1) if (plain(history[addDays(day, -days - gap)])[shopKey]) beforeDay = addDays(day, -days - gap);
      before = beforeDay ? plain(plain(history[beforeDay])[shopKey])[id] || null : null;
    }
    // 近 7 天的数每更新一次记一份，连起来就是这个商品的走势；没记到的日子空着。
    const kept = Object.keys(history).filter((name) => plain(plain(history[name])[shopKey])[id]).sort();
    const trend = [];
    if (kept.length) for (let name = kept[0]; name <= kept[kept.length - 1]; name = addDays(name, 1)) { const row = plain(plain(history[name])[shopKey])[id]; trend.push({ day: name, synced: Boolean(row), ...sumRows(row ? [row] : []) }); }
    const mine = (records) => (item.productKey ? records.filter((record) => `${record.mallId}:${record.localProductId}` === item.productKey).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)).slice(0, 5) : []);
    // 售后单上没有商品流量页的编号：成本表对得上的按它认，对不上的按名字一样认。
    const returned = afterSales.filter((record) => record.mallId === mallId && Date.parse(record.appliedAt) >= nowMs - 30 * DAY_MS
      && (item.productKey && record.localProductId ? `${mallId}:${record.localProductId}` === item.productKey : cleanText(record.productName) === item.name));
    const reasons = new Map();
    for (const record of returned) reasons.set(record.reasonGroup || "没写原因", (reasons.get(record.reasonGroup || "没写原因") || 0) + (count(record.quantity) || 1));
    return {
      ...item, day, before: before && { exposure: before.exposure, clicks: before.clicks, carts: before.carts, orders: before.orders }, beforeDay, trend,
      rank: item.exposure ? mates.filter((row) => row.exposure > item.exposure).length + 1 : 0,
      shop: { count: mates.filter((row) => row.exposure).length, click: sum.exposure ? sum.clicks / sum.exposure : 0, cart: sum.clicks ? sum.carts / sum.clicks : 0, buy: sum.clicks ? sum.orders / sum.clicks : 0 },
      pricing: mine(pricing), activity: mine(activity), flow: mine(flow),
      returns: { count: [...reasons.values()].reduce((total, value) => total + value, 0), reasons: [...reasons].sort((a, b) => b[1] - a[1]).map(([name, value]) => ({ name, count: value })) },
    };
  }).filter(Boolean);
  return { ready: true, hasPeriod: true, period, days, day: summary.day, yesterday: summary.yesterday, stores: summary.stores, rule, products, afterSalesRead: afterSales.length > 0 };
}

const api = { beijingDay, addDays, PERIODS, RULES, saveShopSync, summarizeShop, compareShop, pickProducts, currentProfits, countReturns, newProducts, todoShop, markDone };
if (typeof module !== "undefined" && module.exports) module.exports = api;
else globalThis.OpsShop = api;
})();
