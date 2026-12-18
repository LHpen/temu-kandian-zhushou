// 本地引擎：按成本算核价、报名价、加速够不够赚，记结果、出数据，
// 全部在插件里做，数据存在客户自己的浏览器里，不连任何服务器。
// 插件后台和页面都通过 call(path, body) 调用，读写 Temu 是另一半的事。
// 成本来自「商品成本」表：插件读到的 Temu 商品自动记进来，客户在中控台填进价和重量。
(function () {
"use strict";

const isNode = typeof module !== "undefined" && module.exports;
const P = isNode ? require("./pricing.js") : globalThis.OpsPricing;
const A = isNode ? require("./activity.js") : globalThis.OpsActivity;
const F = isNode ? require("./flow.js") : globalThis.OpsFlow;
const S = isNode ? require("./after-sales.js") : globalThis.OpsAfterSales;
const T = isNode ? require("./shop.js") : globalThis.OpsShop;
const { randomUUID } = isNode ? require("./shim.js") : globalThis.OpsShim;

const KEYS = {
  rules: "ops.rules",
  catalog: "ops.catalog",
  pricing: "ops.pricing",
  activity: "ops.activity",
  flow: "ops.flow",
  afterSales: "ops.afterSales",
  shop: "ops.shop",
  meta: "ops.meta",
  jobs: "ops.jobs",
};
const CATALOG_LIMIT = 20000;
const JOB_TTL_MS = 60 * 60 * 1000;
const DATA_VERSION = 1;
// 上架不满这么多天先不报活动、不开加速（默认 14 天，规则里能改）。
const DEFAULT_NEW_DAYS = 14;

const cleanText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const nowIso = () => new Date().toISOString();
const plain = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
const fail = (message, code = "") => Object.assign(new Error(message), code ? { code } : {});
const money2 = (value) => Math.round(Number(value) * 100) / 100;
const normalizeTitle = (value) => cleanText(value).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

// 正数价格（元）；空、0、乱填都当没填。
function priceOrZero(value) {
  if (value === "" || value == null) return 0;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? money2(number) : 0;
}

// 重量按克存；空、0 当没填。
function gramsOrZero(value) {
  if (value === "" || value == null) return 0;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number * 10) / 10 : 0;
}

function createEngine(storage) {
  // 同一时间只让一个改动在读写，免得中控台保存和插件提交互相盖掉。
  let queue = Promise.resolve();
  const exclusive = (task) => {
    const run = queue.then(task, task);
    queue = run.catch(() => {});
    return run;
  };

  async function load(name) {
    const key = KEYS[name];
    const stored = await storage.get([key]);
    return plain(stored[key]);
  }
  async function save(name, value) {
    await storage.set({ [KEYS[name]]: value });
  }
  async function update(name, mutator) {
    const current = await load(name);
    const result = await mutator(current);
    await save(name, current);
    return result;
  }

  // ---------- 商品成本表 ----------
  function catalogEntries(catalog) {
    return plain(catalog.entries);
  }

  function catalogIndex(entries) {
    const byId = new Map();
    const bySkuCode = new Map();
    const byTitle = new Map();
    const add = (map, key, id) => {
      if (!key) return;
      const list = map.get(key) || new Set();
      list.add(id);
      map.set(key, list);
    };
    for (const entry of Object.values(entries)) {
      for (const id of entry.ids || [entry.id]) if (id) byId.set(String(id), entry.id);
      for (const sku of Object.values(plain(entry.skus))) add(bySkuCode, cleanText(sku.skuCode).toLowerCase(), entry.id);
      add(byTitle, normalizeTitle(entry.title), entry.id);
    }
    return { byId, bySkuCode, byTitle };
  }

  // 同一件商品在核价、活动、流量、售后里给的编号可能不一样（没核对过是不是同一个），
  // 所以先按编号找，找不到按 SKU 货号、再按标题找唯一的一件，找到就把新编号记成别名，免得客户同一件填两次。
  function findEntryId(index, item) {
    for (const id of item.ids) if (index.byId.has(id)) return index.byId.get(id);
    const unique = (set) => (set && set.size === 1 ? [...set][0] : "");
    for (const sku of item.skus) {
      const hit = unique(index.bySkuCode.get(cleanText(sku.skuCode).toLowerCase()));
      if (hit) return hit;
    }
    return unique(index.byTitle.get(normalizeTitle(item.title)));
  }

  // seen: [{ ids: [...], title, imageUrl, mallId, storeName, source, skus: [{ skuId, skuCode, spec }] }]
  function registerSeen(catalog, seen) {
    const entries = catalogEntries(catalog);
    const index = catalogIndex(entries);
    const at = nowIso();
    let added = 0;
    for (const raw of seen) {
      const ids = [...new Set((raw.ids || []).map(cleanText).filter(Boolean))];
      if (!ids.length) continue;
      const item = { ...raw, ids, skus: Array.isArray(raw.skus) ? raw.skus : [] };
      let entryId = findEntryId(index, item);
      let entry = entryId ? entries[entryId] : null;
      if (!entry) {
        entryId = ids[0];
        entry = { id: entryId, ids: [], title: "", imageUrl: "", stores: {}, skus: {}, price: 0, weight: 0, seenIn: [], firstSeenAt: at };
        entries[entryId] = entry;
        added += 1;
      }
      for (const id of ids) if (!entry.ids.includes(id)) entry.ids.push(id);
      for (const id of ids) index.byId.set(id, entryId);
      if (!entry.title && item.title) entry.title = cleanText(item.title).slice(0, 200);
      if (!entry.imageUrl && item.imageUrl) entry.imageUrl = cleanText(item.imageUrl).slice(0, 500);
      if (item.mallId) entry.stores = { ...plain(entry.stores), [cleanText(item.mallId)]: cleanText(item.storeName).slice(0, 80) };
      if (item.source && !entry.seenIn.includes(item.source)) entry.seenIn.push(item.source);
      entry.skus = plain(entry.skus);
      for (const sku of item.skus) {
        const skuId = cleanText(sku.skuId);
        if (!skuId) continue;
        const current = entry.skus[skuId] || { skuId, skuCode: "", spec: "", price: 0, weight: 0 };
        if (!current.skuCode && sku.skuCode) current.skuCode = cleanText(sku.skuCode).slice(0, 80);
        if (!current.spec && sku.spec) current.spec = cleanText(sku.spec).slice(0, 120);
        entry.skus[skuId] = current;
        if (current.skuCode) {
          const set = index.bySkuCode.get(current.skuCode.toLowerCase()) || new Set();
          set.add(entryId);
          index.bySkuCode.set(current.skuCode.toLowerCase(), set);
        }
      }
      entry.lastSeenAt = at;
    }
    // 太多了先丢最久没见过、也没填成本的。
    const all = Object.values(entries);
    if (all.length > CATALOG_LIMIT) {
      all.sort((a, b) => Number(entryHasCost(b)) - Number(entryHasCost(a)) || String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));
      for (const entry of all.slice(CATALOG_LIMIT)) delete entries[entry.id];
    }
    catalog.entries = entries;
    return added;
  }

  function entryHasCost(entry) {
    return priceOrZero(entry.price) > 0 || Object.values(plain(entry.skus)).some((sku) => priceOrZero(sku.price) > 0);
  }

  // 每件商品是不是还缺东西：没进价；或规则里按重量算运费、却没重量。
  function entryMissing(entry, needWeight) {
    const skus = Object.values(plain(entry.skus));
    const missingPrice = skus.length
      ? skus.some((sku) => !priceOrZero(sku.price) && !priceOrZero(entry.price))
      : !priceOrZero(entry.price);
    const missingWeight = needWeight && (skus.length
      ? skus.some((sku) => !gramsOrZero(sku.weight) && !gramsOrZero(entry.weight))
      : !gramsOrZero(entry.weight));
    return { missingPrice, missingWeight };
  }

  // 成本表 → 算法认得的“本地商品”的样子（编号、标题、每个 SKU 的进价和包装重量）。
  function catalogProducts(catalog, { pricedOnly = false } = {}) {
    return Object.values(catalogEntries(catalog))
      .filter((entry) => !pricedOnly || entryHasCost(entry))
      .map((entry) => {
        const productPrice = priceOrZero(entry.price);
        const productWeight = gramsOrZero(entry.weight);
        return {
          id: `cost-${entry.id}`,
          localProductId: `cost-${entry.id}`,
          itemNum: entry.id,
          dianxiaomiPlatformProductIds: entry.ids || [entry.id],
          rawTitle: entry.title,
          mainImage: entry.imageUrl,
          ...(productPrice ? { collectedPrice: productPrice } : {}),
          aiResult: productWeight ? { packageSize: { weight: `${productWeight}g` } } : {},
          rows: Object.values(plain(entry.skus)).map((sku) => ({
            id: sku.skuId,
            skuCode: sku.skuCode,
            spec1Value: sku.spec,
            ...(priceOrZero(sku.price) ? { collectedPrice: priceOrZero(sku.price) } : {}),
            packageWeight: gramsOrZero(sku.weight) ? `${gramsOrZero(sku.weight)}g` : "",
          })),
        };
      });
  }

  // 现在卖一件的成本：各规格里最便宜的那个，和成交记录里记的是同一个口径。
  function unitCost(entry, siteId, rules) {
    const [product] = catalogProducts({ entries: { [entry.id]: entry } });
    const costs = P.costsForSite(costsOf(rules), siteId);
    const all = (product.rows.length ? product.rows : [null]).map((row) => {
      const weight = P.skuPackageWeightGrams(product, row);
      return P.costsNeedWeight(costs) && !weight ? 0 : P.skuCostBreakdown(P.collectedSupplyPrice(product, row), weight, costs).totalCost;
    }).filter((cost) => cost > 0);
    return all.length ? Math.min(...all) : 0;
  }

  // ---------- 规则 ----------
  function pricingRuleSummary(rule) {
    const config = P.normalizePricingConfig(rule || {});
    const costItems = [
      ...(config.costs.shippingFee ? [{ name: "运费包装等", kind: "fixed", value: config.costs.shippingFee }] : []),
      ...config.costs.items,
    ];
    return {
      minProfit: config.value,
      maxRetries: config.maxRetries,
      costItems,
      costFormula: P.costFormulaText({ items: costItems }),
      extraCost: costItems.filter((item) => item.kind === "fixed").reduce((sum, item) => sum + item.value, 0),
      siteFreight: Array.isArray(config.costs.siteFreight) ? config.costs.siteFreight : [],
    };
  }

  function activityRuleSummary(rules) {
    const rule = rules.activity ? A.normalizeActivityRule(rules.activity) : null;
    const pricingRule = rules.pricing ? pricingRuleSummary(rules.pricing) : null;
    const minProfit = rule ? rule.minProfit : (pricingRule ? pricingRule.minProfit : 5);
    const mode = rule?.mode === "discount" ? "discount" : "profit";
    return {
      configured: Boolean(rule),
      mode,
      minProfit,
      maxDiscount: mode === "discount" ? rule.maxDiscount : 8,
      ruleText: A.activityRuleText(mode === "discount" ? rule : { mode, minProfit }),
      raiseToFloor: rule ? rule.raiseToFloor : true,
      newDays: rule ? rule.newDays : DEFAULT_NEW_DAYS,
      costFormula: pricingRule ? pricingRule.costFormula : "进价",
      costItems: pricingRule ? pricingRule.costItems : [],
      pricingRuleReady: Boolean(pricingRule),
    };
  }

  function flowRuleSummary(rules) {
    const rule = rules.flow ? F.normalizeFlowRule(rules.flow) : null;
    const pricingRule = rules.pricing ? pricingRuleSummary(rules.pricing) : null;
    const normalized = F.normalizeFlowRule(rule || {});
    return {
      configured: Boolean(rule),
      minProfit: rule ? rule.minProfit : (pricingRule ? pricingRule.minProfit : 5),
      level: normalized.level,
      levelName: F.FLOW_LEVELS[normalized.level],
      days: normalized.days,
      autoRenew: normalized.autoRenew,
      newDays: rule ? normalized.newDays : DEFAULT_NEW_DAYS,
      costFormula: pricingRule ? pricingRule.costFormula : "进价",
      costItems: pricingRule ? pricingRule.costItems : [],
      pricingRuleReady: Boolean(pricingRule),
    };
  }

  function costsOf(rules) {
    return P.normalizePricingConfig(rules.pricing || {}).costs;
  }

  // 规则页“各站点头程运费”：列出最近一次核价读到的站点，加上已经填过的。
  function knownSites(pricing, rules) {
    const byId = new Map();
    for (const item of Array.isArray(pricing.lastPreviewSourceItems) ? pricing.lastPreviewSourceItems : []) {
      const siteId = cleanText(item?.siteId);
      if (!/^\d+$/.test(siteId)) continue;
      const entry = byId.get(siteId) || { siteId, siteName: cleanText(item.siteName).slice(0, 20), orders: new Set() };
      if (!entry.siteName) entry.siteName = cleanText(item.siteName).slice(0, 20);
      entry.orders.add(cleanText(item.priceOrderId));
      byId.set(siteId, entry);
    }
    for (const site of costsOf(rules).siteFreight || []) {
      if (!byId.has(site.siteId)) byId.set(site.siteId, { siteId: site.siteId, siteName: site.siteName, orders: new Set() });
    }
    return [...byId.values()]
      .map((entry) => ({ siteId: entry.siteId, siteName: entry.siteName || `站点 ${entry.siteId}`, pendingCount: entry.orders.size }))
      .sort((a, b) => b.pendingCount - a.pendingCount || a.siteName.localeCompare(b.siteName, "zh-CN"))
      .slice(0, 80);
  }

  function validatePricingRule(raw = {}) {
    const minProfit = Number(raw.minProfit);
    if (raw.minProfit === "" || !Number.isFinite(minProfit) || minProfit < 0 || minProfit > 10000) throw fail("每件至少赚多少，请填 0 到 10000 之间的数字");
    const rawItems = Array.isArray(raw.costItems) ? raw.costItems : [];
    if (rawItems.length > 12) throw fail("成本项最多 12 项");
    for (const item of rawItems) {
      const name = cleanText(item?.name);
      const value = Number(item?.value);
      const percent = item?.kind === "percent";
      if (!name) throw fail("每个成本项都要填名字，比如包装费、头程运费");
      if (name.length > 20) throw fail(`成本项“${name.slice(0, 20)}…”名字太长，20 个字以内`);
      if (item?.value === "" || !Number.isFinite(value) || value < 0 || value > (percent ? 100 : 10000)) {
        throw fail(percent ? `“${name}”请填 0 到 100 之间的百分比`
          : item?.kind === "per_kg" ? `“${name}”请填 0 到 10000 之间的每公斤价格` : `“${name}”请填 0 到 10000 之间的金额`);
      }
    }
    const siteFreight = Array.isArray(raw.siteFreight) ? raw.siteFreight : [];
    if (siteFreight.length > 80) throw fail("站点最多 80 个");
    for (const entry of siteFreight) {
      const value = Number(entry?.perKg);
      if (!/^\d+$/.test(cleanText(entry?.siteId))) throw fail("站点不对，请刷新页面后再填");
      if (entry?.perKg !== "" && entry?.perKg != null && (!Number.isFinite(value) || value < 0 || value > 10000)) {
        throw fail(`“${cleanText(entry?.siteName) || "站点"}”的头程运费请填 0 到 10000 之间的每公斤价格`);
      }
    }
    const maxRetries = Math.trunc(Number(raw.maxRetries ?? 3));
    if (!(maxRetries >= 1 && maxRetries <= 10)) throw fail("最多重报几次，请填 1 到 10");
    return P.normalizePricingConfig({
      method: "fixed_markup",
      value: minProfit,
      maxRetries,
      configured: true,
      costs: { items: P.normalizeCostItems(rawItems), siteFreight },
    });
  }

  // 上架不满几天的新品先不报活动、不开加速；空着就是新老一起。
  function validateNewDays(value, what) {
    if (value === "" || value == null) return 0;
    const days = Number(value);
    if (!Number.isInteger(days) || days < 0 || days > 60) throw fail(`${what}的新品天数请填 0 到 60 之间的整数`);
    return days;
  }

  function validateActivityRule(raw = {}, previous = null) {
    const mode = raw.mode === "discount" ? "discount" : "profit";
    const maxDiscount = Number(raw.maxDiscount);
    if (mode === "discount" && (!Number.isFinite(maxDiscount) || maxDiscount < 1 || maxDiscount > 9.9 || Math.abs(maxDiscount * 10 - Math.round(maxDiscount * 10)) > 1e-6)) {
      throw fail("报活动最多打几折，请填 1 到 9.9 之间的数字，最多一位小数");
    }
    const previousProfit = Number(previous?.minProfit);
    const minProfit = mode === "discount" && (raw.minProfit === undefined || raw.minProfit === "" || raw.minProfit === null)
      ? (Number.isFinite(previousProfit) ? previousProfit : 5)
      : Number(raw.minProfit);
    if (!Number.isFinite(minProfit) || minProfit < 0 || minProfit > 10000) throw fail("报活动每件至少赚多少，请填 0 到 10000 之间的数字");
    return A.normalizeActivityRule({ mode, maxDiscount, minProfit, raiseToFloor: raw.raiseToFloor !== false, newDays: validateNewDays(raw.newDays, "报活动"), configured: true });
  }

  function validateFlowRule(raw = {}) {
    const minProfit = Number(raw.minProfit);
    if (raw.minProfit === "" || !Number.isFinite(minProfit) || minProfit < 0 || minProfit > 10000) throw fail("流量加速每件至少赚多少，请填 0 到 10000 之间的数字");
    const level = Math.trunc(Number(raw.level));
    if (!F.FLOW_LEVELS[level]) throw fail("请选普通、高级或超级加速");
    const days = Math.trunc(Number(raw.days));
    if (!(days >= 1 && days <= 30)) throw fail("加速天数请填 1 到 30 天");
    return F.normalizeFlowRule({ minProfit, level, days, autoRenew: raw.autoRenew === true, newDays: validateNewDays(raw.newDays, "流量加速"), configured: true });
  }

  // ---------- 进行中的提交（报活动、流量加速、核价）：存一份，插件后台中途被浏览器重启也找得到 ----------
  async function putJob(job) {
    await update("jobs", (jobs) => {
      const cutoff = Date.now() - JOB_TTL_MS;
      for (const [id, item] of Object.entries(jobs)) if (Date.parse(item.createdAt || "") < cutoff) delete jobs[id];
      jobs[job.id] = job;
    });
  }
  async function takeJob(id, kind, expiredText) {
    let job = null;
    await update("jobs", (jobs) => {
      job = jobs[cleanText(id)] || null;
      if (job && job.kind === kind) delete jobs[job.id];
    });
    if (!job || job.kind !== kind || Date.parse(job.createdAt || "") < Date.now() - JOB_TTL_MS) throw fail(expiredText);
    return job;
  }
  async function assertNoActiveJob(kind, text) {
    const jobs = await load("jobs");
    const cutoff = Date.now() - JOB_TTL_MS;
    if (Object.values(jobs).some((job) => job.kind === kind && Date.parse(job.createdAt || "") >= cutoff)) throw fail(text);
  }
  async function touchPlugin(kind, patch = {}) {
    await update("meta", (meta) => {
      meta.pluginLastUsedAt = nowIso();
      meta.lastRuns = { ...plain(meta.lastRuns), [kind]: { at: nowIso(), ...patch } };
    });
  }

  // ---------- 核价 ----------
  function pricingPreviewPayload(preview, rule) {
    const range = (value) => ({ min: Number(value?.min || 0), max: Number(value?.max || 0) });
    const limit = 400;
    const taken = { agree: 0, reprice: 0, reject: 0, skip: 0 };
    const rows = (preview.rows || []).filter((row) => {
      const bucket = ["agree", "reprice", "reject"].includes(row?.status) ? row.status : "skip";
      if (taken[bucket] >= limit) return false;
      taken[bucket] += 1;
      return true;
    });
    return {
      fingerprint: preview.fingerprint,
      mallId: preview.mallId,
      storeName: preview.storeName,
      pricingMode: preview.pricingMode,
      total: preview.total,
      notOwnCount: Number(preview.unmatchedCount || 0),
      missingCostCount: (preview.rows || []).filter((row) => row.status === "missing_supply" || row.status === "missing_weight").length,
      readyCount: preview.readyCount,
      actionCounts: preview.actionCounts,
      rule: pricingRuleSummary(rule),
      rows: rows.map((row) => ({
        id: row.id,
        siteName: row.siteName || "",
        productName: row.productName,
        imageUrl: row.imageUrl,
        status: row.status,
        reason: row.reason,
        round: row.round,
        maxRetries: row.maxRetries,
        skuCount: row.skuCount,
        review: range(row.reviewRange),
        cost: range(row.costRange),
        proposed: range(row.proposedRange),
        reviewProfit: range(row.reviewProfitRange),
      })),
    };
  }

  function seenFromPricingItems(items, mallId, storeName) {
    const bySpu = new Map();
    for (const item of items) {
      const spuId = cleanText(item?.spuId);
      if (!spuId) continue;
      const entry = bySpu.get(spuId) || { ids: [spuId], title: item.productName, imageUrl: item.imageUrl, mallId, storeName, source: "核价", skus: [] };
      entry.skus.push({ skuId: item.skuId, skuCode: item.skuCode, spec: item.skuSpec });
      bySpu.set(spuId, entry);
    }
    return [...bySpu.values()];
  }

  async function pricingPreview(body = {}) {
    const mallId = cleanText(body.mallId);
    if (!/^\d+$/.test(mallId)) throw fail("没有读到 Temu 店铺，请刷新 Temu 卖家后台后再试");
    const pricingMode = body.pricingMode === "full" ? "full" : "half";
    const storeName = cleanText(body.storeName).slice(0, 80);
    const rules = await load("rules");
    if (!rules.pricing) return { needsRule: true };
    await assertNoActiveJob("pricing", "上一次核价还在提交，请等它完成");
    const items = Array.isArray(body.items) ? body.items.slice(0, 20000) : [];
    const catalog = await load("catalog");
    registerSeen(catalog, seenFromPricingItems(items, mallId, storeName));
    await save("catalog", catalog);
    const rule = P.normalizePricingConfig({ ...rules.pricing, mallId: "", configured: true });
    let payload = null;
    await update("pricing", (pricing) => {
      const preview = P.buildPricingPreview({
        items,
        config: { ...rule, mallId, pricingMode, configured: true },
        products: catalogProducts(catalog),
        overrides: plain(pricing.supplyOverrides),
        rounds: plain(pricing.rounds),
        mallId,
        storeName,
        pricingMode,
        onlyOwnProducts: true,
      });
      pricing.lastPreview = preview;
      pricing.lastPreviewSourceItems = items;
      pricing.lastSubmission = null;
      payload = pricingPreviewPayload(preview, rule);
    });
    await touchPlugin("pricingRead", { total: payload.total, ready: payload.readyCount, missingCost: payload.missingCostCount, storeName });
    return { needsRule: false, preview: payload };
  }

  async function pricingPlan(body = {}) {
    const pricing = await load("pricing");
    const preview = pricing.lastPreview;
    if (!preview || preview.policyVersion !== P.PRICING_PREVIEW_POLICY_VERSION || cleanText(body.previewFingerprint) !== cleanText(preview.fingerprint)) {
      throw fail("核价结果已经变了，请重新点“一键核价”");
    }
    await assertNoActiveJob("pricing", "上一次核价还在提交，请等它完成");
    const decisions = P.submissionDecisions(preview, []);
    if (!decisions.length) throw fail("这次没有要提交的商品");
    const job = {
      id: `pricing-${randomUUID()}`,
      kind: "pricing",
      mallId: preview.mallId,
      pricingMode: preview.pricingMode,
      previewFingerprint: preview.fingerprint,
      selectedIds: decisions.map((decision) => decision.id),
      decisions,
      createdAt: nowIso(),
    };
    await putJob(job);
    return { jobId: job.id, mallId: preview.mallId, pricingMode: preview.pricingMode, decisions };
  }

  async function pricingResult(body = {}) {
    const job = await takeJob(body.jobId, "pricing", "核价任务不存在或已经过期");
    if (!body.success) {
      await touchPlugin("pricing", { status: "failed", error: cleanText(body.error).slice(0, 200) });
      return { job: { id: job.id, status: "failed" } };
    }
    const result = plain(body.result);
    let submission = null;
    await update("pricing", (pricing) => {
      const appliedIds = new Set((result.appliedIds || []).map(cleanText));
      const pendingIds = new Set((result.pendingIds || []).map(cleanText));
      const unknownIds = new Set((result.unknownIds || []).map(cleanText));
      const selectedIds = new Set(job.selectedIds.map(cleanText));
      const status = pendingIds.size || unknownIds.size ? "unconfirmed" : "success";
      const submittedAt = nowIso();
      const samePreview = pricing.lastPreview?.fingerprint === job.previewFingerprint;
      const newRecords = P.buildPricingRecords({
        preview: samePreview ? pricing.lastPreview : null,
        decisions: job.decisions,
        appliedIds: [...appliedIds],
        pendingIds: [...pendingIds],
        unknownIds: [...unknownIds],
        submittedAt,
      });
      pricing.recordStats = P.addPricingRecordStats(P.pricingRecordStats({ records: pricing.records || [], recordStats: pricing.recordStats }), newRecords);
      pricing.records = P.mergePricingRecords(pricing.records || [], newRecords);
      pricing.rounds = P.rememberConfirmedPricingRounds(plain(pricing.rounds), job.decisions, [...appliedIds], job.mallId, job.pricingMode);
      if (samePreview) {
        pricing.lastPreview = {
          ...pricing.lastPreview,
          rows: (pricing.lastPreview.rows || []).map((row) => {
            if (!selectedIds.has(cleanText(row.id))) return row;
            const nextStatus = appliedIds.has(cleanText(row.id)) ? "submitted"
              : pendingIds.has(cleanText(row.id)) || unknownIds.has(cleanText(row.id)) ? "unconfirmed" : "submit_failed";
            return { ...row, status: nextStatus, selected: false };
          }),
        };
      }
      submission = { id: job.id, status, appliedIds: [...appliedIds], pendingIds: [...pendingIds], unknownIds: [...unknownIds], submittedAt };
      pricing.lastSubmission = submission;
    });
    await touchPlugin("pricing", { status: submission.status, applied: submission.appliedIds.length });
    return { job: { id: job.id, status: submission.status === "unconfirmed" ? "unconfirmed" : "success" } };
  }

  // ---------- 报活动 ----------
  function seenFromActivities(activities, mallId, storeName) {
    const byProduct = new Map();
    for (const activity of activities) {
      for (const product of Array.isArray(activity?.products) ? activity.products : []) {
        const productId = cleanText(product?.productId);
        if (!productId) continue;
        const entry = byProduct.get(productId) || { ids: [productId], title: product.productName, imageUrl: product.imageUrl, mallId, storeName, source: "报活动", skus: [] };
        for (const site of Array.isArray(product.sites) ? product.sites : []) {
          for (const skc of Array.isArray(site?.skcs) ? site.skcs : []) {
            for (const sku of Array.isArray(skc?.skus) ? skc.skus : []) {
              entry.skus.push({ skuId: sku.skuId, skuCode: sku.extCode || skc.extCode, spec: sku.skuName || sku.spec || "" });
            }
          }
        }
        byProduct.set(productId, entry);
      }
    }
    return [...byProduct.values()];
  }

  async function activityPreview(body = {}) {
    const mallId = cleanText(body.mallId);
    if (!/^\d+$/.test(mallId)) throw fail("没有读到 Temu 店铺，请刷新 Temu 卖家后台后再试");
    const pricingMode = body.pricingMode === "full" ? "full" : "half";
    const storeName = cleanText(body.storeName).slice(0, 80);
    const rules = await load("rules");
    if (!rules.activity) return { needsRule: true };
    await assertNoActiveJob("activity", "上一次报活动还在提交，请等它完成");
    const activities = Array.isArray(body.activities) ? body.activities.slice(0, 200) : [];
    const catalog = await load("catalog");
    registerSeen(catalog, seenFromActivities(activities, mallId, storeName));
    await save("catalog", catalog);
    const newDays = A.normalizeActivityRule(rules.activity).newDays;
    const fresh = newDays ? T.newProducts(await load("shop"), { mallId, days: newDays }) : null;
    let payload = null;
    await update("activity", (state) => {
      const preview = A.buildActivityPreview({
        // 报上就撤不回，分不出新老时宁可先不报。
        holdReason: (productId, name) => (!fresh ? "" : !fresh.ready ? "店铺数据超过一天没读，分不出新品，先点「同步店铺数据」" : fresh.isNew(productId, name) ? `新品，上架才 ${fresh.listedDays(productId, name)} 天，先不报` : ""),
        activities,
        products: catalogProducts(catalog),
        costs: costsOf(rules),
        rule: rules.activity,
        mallId,
        storeName,
        pricingMode,
        records: Array.isArray(state.records) ? state.records : [],
        helpers: P,
      });
      state.lastPreview = preview;
      const range = (value) => ({ min: Number(value?.min || 0), max: Number(value?.max || 0) });
      payload = {
        fingerprint: preview.fingerprint,
        mallId: preview.mallId,
        storeName: preview.storeName,
        pricingMode: preview.pricingMode,
        rule: activityRuleSummary(rules),
        enrollCount: preview.enrollCount,
        blockedCount: preview.blockedCount,
        enrolledCount: preview.enrolledCount,
        notOwnCount: preview.notOwnCount,
        notOwnProductCount: preview.notOwnProductCount,
        newCount: fresh?.ready ? preview.heldBackCount : 0,
        needShop: Boolean(fresh && !fresh.ready && preview.heldBackCount),
        activities: preview.activityCounts,
        rows: (preview.rows || []).slice(0, 1500).map((row) => ({
          id: row.id,
          activityKey: row.activityKey,
          productName: row.productName,
          imageUrl: row.imageUrl,
          status: row.status,
          reason: row.reason,
          raised: row.raised,
          cost: range(row.cost),
          suggested: range(row.suggested),
          price: range(row.price),
          profit: range(row.profit),
        })),
      };
    });
    await touchPlugin("activityRead", { enroll: payload.enrollCount, blocked: payload.blockedCount, storeName });
    return { needsRule: false, preview: payload };
  }

  async function activityPlan(body = {}) {
    const state = await load("activity");
    const preview = state.lastPreview;
    if (!preview || preview.policyVersion !== A.ACTIVITY_PREVIEW_POLICY_VERSION || cleanText(body.previewFingerprint) !== cleanText(preview.fingerprint)) {
      throw fail("报名单已经变了，请重新点“报活动”读一次");
    }
    await assertNoActiveJob("activity", "上一次报活动还在提交，请等它完成");
    const activityKeys = Array.isArray(body.activityKeys) ? body.activityKeys.map(cleanText).filter(Boolean) : [];
    if (Array.isArray(body.activityKeys) && !activityKeys.length) throw fail("至少勾一个活动");
    const batches = A.activitySubmissionBatches(preview, activityKeys.length ? activityKeys : null);
    if (!batches.length) throw fail("这次没有可以报名的商品");
    const job = {
      id: `activity-${randomUUID()}`,
      kind: "activity",
      previewFingerprint: preview.fingerprint,
      mallId: preview.mallId,
      pricingMode: preview.pricingMode,
      batches: batches.map((batch) => ({ activityKey: batch.activityKey, productIds: batch.productIds, rowIds: batch.rowIds })),
      createdAt: nowIso(),
    };
    await putJob(job);
    return {
      jobId: job.id,
      mallId: preview.mallId,
      pricingMode: preview.pricingMode,
      batches: batches.map((batch, index) => ({ index, activityKey: batch.activityKey, activityName: batch.activityName, body: batch.body })),
    };
  }

  async function activityResult(body = {}) {
    const job = await takeJob(body.jobId, "activity", "这次报名已经过期，请重新点“报活动”");
    const outcomes = [];
    const reported = new Map((Array.isArray(body.batches) ? body.batches : []).map((item) => [Number(item?.index), item]));
    job.batches.forEach((batch, index) => {
      const item = reported.get(index);
      if (!item) return;
      let results;
      if (item.response && typeof item.response === "object") {
        results = A.activitySubmissionResults(batch.productIds, item.response);
      } else {
        const error = cleanText(item.error) || "Temu 没有确认报名结果";
        const status = item.notSent === true ? null
          : item.unverified === true ? "unverified"
            : A.isActivityEligibilityRejection(error) ? "ineligible" : "failed";
        if (!status) return;
        results = batch.productIds.map((productId) => ({ productId, status, error }));
      }
      results.forEach((result, position) => outcomes.push({ ...result, rowId: batch.rowIds[position], activityKey: batch.activityKey }));
    });
    let records = [];
    const finishedAt = nowIso();
    await update("activity", (state) => {
      const preview = state.lastPreview;
      if (!preview || preview.fingerprint !== job.previewFingerprint) return;
      records = A.buildActivityRecords({ preview, results: outcomes, submittedAt: finishedAt });
      state.records = A.mergeActivityRecords(Array.isArray(state.records) ? state.records : [], records);
      state.lastPreview = null;
    });
    const count = (status) => outcomes.filter((item) => item.status === status).length;
    const counts = { success: count("success"), failed: count("failed"), ineligible: count("ineligible"), unverified: count("unverified") };
    await touchPlugin("activity", counts);
    return {
      counts,
      errors: [...new Set(outcomes.filter((item) => item.status === "failed" && item.error).map((item) => item.error))].slice(0, 3),
      recorded: records.length,
    };
  }

  // ---------- 流量加速 ----------
  async function flowMatch(body = {}) {
    const mallId = cleanText(body.mallId);
    if (!/^\d+$/.test(mallId)) throw fail("没有读到 Temu 店铺，请刷新 Temu 商品流量页后再试");
    const storeName = cleanText(body.storeName).slice(0, 80);
    const rules = await load("rules");
    if (!rules.flow) return { needsRule: true };
    await assertNoActiveJob("flow", "上一次流量加速还在开启，请等它完成");
    const all = Array.isArray(body.items) ? body.items.slice(0, 5000) : [];
    const { newDays } = F.normalizeFlowRule(rules.flow);
    const items = all.filter((item) => !(newDays && Number(item?.listedAt) > 0 && Date.now() - Number(item.listedAt) < newDays * 24 * 60 * 60 * 1000));
    const catalog = await load("catalog");
    const seen = new Map();
    for (const item of items) {
      const productId = cleanText(item?.productId);
      if (productId && !seen.has(productId)) seen.set(productId, { ids: [productId], title: item.goodsName, imageUrl: item.imageUrl, mallId, storeName, source: "流量加速", skus: [] });
    }
    registerSeen(catalog, [...seen.values()]);
    await save("catalog", catalog);
    const flow = await load("flow");
    // 只给填了进价的商品读档位价：没填的读了也算不了，还白白多发请求、容易被 Temu 限流。
    const matched = F.matchFlowProducts({
      items,
      products: catalogProducts(catalog, { pricedOnly: true }),
      records: Array.isArray(flow.records) ? flow.records : [],
      mallId,
      helpers: P,
    });
    return { needsRule: false, rule: flowRuleSummary(rules), ...matched, missingCostCount: matched.notOwnCount, newCount: all.length - items.length };
  }

  async function flowPreview(body = {}) {
    const mallId = cleanText(body.mallId);
    if (!/^\d+$/.test(mallId)) throw fail("没有读到 Temu 店铺，请刷新 Temu 商品流量页后再试");
    const storeName = cleanText(body.storeName).slice(0, 80);
    const rules = await load("rules");
    if (!rules.flow) return { needsRule: true };
    await assertNoActiveJob("flow", "上一次流量加速还在开启，请等它完成");
    const items = Array.isArray(body.items) ? body.items.slice(0, 3000) : [];
    const catalog = await load("catalog");
    registerSeen(catalog, items.map((item) => ({
      ids: [item.productId],
      title: item.goodsName,
      imageUrl: item.imageUrl,
      mallId,
      storeName,
      source: "流量加速",
      skus: (Array.isArray(item.skus) ? item.skus : []).map((sku) => ({ skuId: sku.skuId, skuCode: sku.extCode })),
    })));
    await save("catalog", catalog);
    let payload = null;
    await update("flow", (flow) => {
      const preview = F.buildFlowPreview({
        items,
        products: catalogProducts(catalog, { pricedOnly: true }),
        costs: costsOf(rules),
        rule: rules.flow,
        mallId,
        storeName,
        records: Array.isArray(flow.records) ? flow.records : [],
        helpers: P,
      });
      flow.lastPreview = preview;
      const range = (value) => ({ min: Number(value?.min || 0), max: Number(value?.max || 0) });
      payload = {
        fingerprint: preview.fingerprint,
        mallId: preview.mallId,
        storeName: preview.storeName,
        rule: flowRuleSummary(rules),
        boostCount: preview.boostCount,
        blockedCount: preview.blockedCount,
        notOwnCount: preview.notOwnCount + (Number(body.notOwnCount) > 0 ? Math.trunc(Number(body.notOwnCount)) : 0),
        heldCount: preview.heldCount,
        newCount: Math.max(0, Math.trunc(Number(body.newCount) || 0)),
        rows: preview.rows.slice(0, 1500).map((row) => ({
          id: row.id,
          productName: row.productName,
          siteName: row.siteName,
          imageUrl: row.imageUrl,
          status: row.status,
          reason: row.reason,
          cost: range(row.cost),
          tier: range(row.tier),
          current: range(row.current),
          profit: range(row.profit),
        })),
      };
    });
    await touchPlugin("flowRead", { boost: payload.boostCount, blocked: payload.blockedCount, storeName });
    return { needsRule: false, preview: payload };
  }

  async function flowPlan(body = {}) {
    const flow = await load("flow");
    const preview = flow.lastPreview;
    if (!preview || preview.policyVersion !== F.FLOW_PREVIEW_POLICY_VERSION || cleanText(body.previewFingerprint) !== cleanText(preview.fingerprint)) {
      throw fail("加速清单已经变了，请重新点“流量加速”读一次");
    }
    await assertNoActiveJob("flow", "上一次流量加速还在开启，请等它完成");
    const wanted = Array.isArray(body.rowIds) ? new Set(body.rowIds.map(cleanText).filter(Boolean)) : null;
    const items = F.flowSubmissionItems(preview).filter((item) => !wanted || wanted.has(item.rowId));
    if (!items.length) throw fail("这次没有可以开流量加速的商品");
    const job = { id: `flow-${randomUUID()}`, kind: "flow", previewFingerprint: preview.fingerprint, mallId: preview.mallId, rowIds: items.map((item) => item.rowId), createdAt: nowIso() };
    await putJob(job);
    return { jobId: job.id, mallId: preview.mallId, items };
  }

  async function flowResult(body = {}) {
    const job = await takeJob(body.jobId, "flow", "这次流量加速已经过期，请重新点“流量加速”");
    const allowed = new Set(job.rowIds);
    const results = (Array.isArray(body.results) ? body.results : [])
      .filter((item) => allowed.has(cleanText(item?.rowId)) && ["success", "blocked", "failed", "unverified"].includes(item?.status))
      .map((item) => ({ rowId: cleanText(item.rowId), status: item.status, error: cleanText(item.error).slice(0, 200) }));
    let records = [];
    const finishedAt = nowIso();
    await update("flow", (flow) => {
      const preview = flow.lastPreview;
      if (!preview || preview.fingerprint !== job.previewFingerprint) return;
      records = F.buildFlowRecords({ preview, results, submittedAt: finishedAt });
      flow.records = F.mergeFlowRecords(Array.isArray(flow.records) ? flow.records : [], records);
      flow.lastPreview = null;
    });
    const count = (status) => results.filter((item) => item.status === status).length;
    const counts = { success: count("success"), blocked: count("blocked"), failed: count("failed"), unverified: count("unverified") };
    await touchPlugin("flow", counts);
    return {
      counts,
      errors: [...new Set(results.filter((item) => item.status === "failed" && item.error).map((item) => item.error))].slice(0, 3),
      recorded: records.length,
    };
  }

  // ---------- 售后 ----------
  async function afterSalesKnown(body = {}) {
    const mallId = cleanText(body.mallId);
    if (!/^\d+$/.test(mallId)) throw fail("没有读到 Temu 店铺，请刷新 Temu 售后页后再试");
    return { known: S.knownAfterSales(await load("afterSales"), mallId) };
  }

  async function afterSalesResult(body = {}) {
    const mallId = cleanText(body.mallId);
    if (!/^\d+$/.test(mallId)) throw fail("没有读到 Temu 店铺，请刷新 Temu 售后页后再试");
    const storeName = cleanText(body.storeName).slice(0, 80);
    const rawItems = Array.isArray(body.items) ? body.items.slice(0, S.AFTER_SALE_ITEM_LIMIT) : [];
    const items = rawItems.map((item) => S.normalizeAfterSaleItem(item, { mallId, storeName })).filter(Boolean);
    const catalog = await load("catalog");
    const bySpu = new Map();
    for (const item of items) {
      if (!item.spuId) continue;
      const entry = bySpu.get(item.spuId) || { ids: [item.spuId], title: item.productName, imageUrl: item.imageUrl, mallId, storeName, source: "售后", skus: [] };
      if (item.skuId) entry.skus.push({ skuId: item.skuId, skuCode: item.skuCode, spec: item.skuText });
      bySpu.set(item.spuId, entry);
    }
    registerSeen(catalog, [...bySpu.values()]);
    await save("catalog", catalog);
    const products = catalogProducts(catalog);
    const cache = new Map();
    for (const item of items) {
      const key = item.spuId || item.skuCode || item.productName;
      if (!key) continue;
      if (!cache.has(key)) {
        const local = P.findLocalProduct([{ spuId: item.spuId, skuCode: item.skuCode, productName: item.productName }], products);
        cache.set(key, cleanText(local?.localProductId || local?.id));
      }
      item.localProductId = cache.get(key);
    }
    const syncedAt = nowIso();
    await update("afterSales", (state) => {
      const current = S.normalizeAfterSalesState(state);
      state.records = S.mergeAfterSaleRecords(current.records, items);
      state.syncs = { ...current.syncs, [mallId]: { storeName, syncedAt, from: cleanText(body.from).slice(0, 40), to: cleanText(body.to).slice(0, 40), count: items.length } };
    });
    await touchPlugin("afterSales", { saved: items.length, storeName });
    return {
      saved: items.length,
      linked: items.filter((item) => item.localProductId).length,
      pending: items.filter((item) => item.status === "pending").length,
      syncedAt,
    };
  }

  // ---------- 店铺数据 ----------
  async function shopResult(body = {}) {
    const mallId = cleanText(body.mallId);
    if (!/^\d+$/.test(mallId)) throw fail("没有读到 Temu 店铺，请刷新 Temu 页面后再试");
    const storeName = cleanText(body.storeName).slice(0, 80);
    const week = plain(body.week);
    if (!Array.isArray(week.rows)) throw fail("没有读到商品流量，请重试");
    // 出过单的商品记进成本表，好让客户填进价、看卖一件赚多少；没出单的不记，免得成本表一下多出几千个。
    const periods = Object.fromEntries(T.PERIODS.map((name) => [name, plain(body[name])]).filter(([, data]) => Array.isArray(data.rows)));
    const sold = [...new Map(Object.values(periods).flatMap((data) => data.rows).filter((row) => Number(row?.orders) > 0).map((row) => [cleanText(row.productId), row])).values()];
    await update("catalog", (catalog) => registerSeen(catalog, sold.map((row) => ({
      ids: [cleanText(row.productId)], title: row.name, imageUrl: row.imageUrl, mallId, storeName, source: "出单", skus: [],
    }))));
    const saved = await update("shop", (state) => T.saveShopSync(state, {
      mallId, storeName, region: body.region, periods, syncedAt: nowIso(),
    }));
    await touchPlugin("shop", { saved: saved.saved, storeName });
    const summary = await shopSummary({ mallId });
    return { ...saved, focus: Object.fromEntries(Object.entries(summary.focus).map(([name, list]) => [name, list.total])) };
  }

  // 中控台「问数据」按条件查商品用：看板只给每类前几个，这里能排序、能按名字找。
  async function askProducts(body = {}) {
    const summary = await shopSummary({ mallId: body.mallId, period: body.period }, true);
    if (!summary.ready) return { ready: false, total: 0, rows: [] };
    // 客户从 Temu 复制来的名字：全角半角、空格标点、大小写不一样，结尾带「…」，前面带「商品编号」都要能搜到。
    const query = normalizeTitle(String(body.query ?? "").normalize("NFKC")).replace(/^(商品)?(编号|id)(?=\d)/, "");
    const matches = (item) => {
      const name = normalizeTitle(String(item.name).normalize("NFKC"));
      // 存的时候太长的名字截过，贴来的可能更长。
      return !query || name.includes(query) || (name.length >= 20 && query.startsWith(name)) || String(item.productId).includes(query);
    };
    const desc = (name) => (a, b) => b[name] - a[name] || b.exposure - a.exposure;
    const sorts = {
      orders: desc("orders"), exposure: desc("exposure"), clicks: desc("clicks"), carts: desc("carts"),
      rise: (a, b) => (b.expRel ?? -Infinity) - (a.expRel ?? -Infinity), fall: (a, b) => (a.expRel ?? Infinity) - (b.expRel ?? Infinity),
      profit_low: (a, b) => a.profit - b.profit, profit_high: (a, b) => b.profit - a.profit,
    };
    const sort = sorts[body.sort] ? body.sort : "orders";
    const only = { sold: (item) => item.orders > 0, not_sold: (item) => !item.orders, cart_no_pay: (item) => item.carts > 0 && !item.orders, limited: (item) => item.limited }[body.only] || (() => true);
    // 这个时段一次都没读到过时没有商品清单。
    const items = [...(summary.items || [])];
    // 找指定商品时，这个时段没曝光的也要找得到，从别的时段补，放在后面。
    const quiet = [];
    if (body.anyTime && query) {
      const have = new Set(items.map((item) => item.key));
      for (const period of ["month", "yesterday", "today"]) {
        for (const item of (await shopSummary({ mallId: body.mallId, period }, true)).items || []) {
          if (have.has(item.key) || !matches(item)) continue;
          have.add(item.key);
          quiet.push({ ...item, exposure: 0, clicks: 0, carts: 0, orders: 0, expRel: null, prevExposure: null, quiet: true });
        }
      }
    }
    const rows = [...items, ...quiet]
      .filter(only)
      .filter(matches)
      // 按赚多少排时，不知道赚多少的排不了，不列。
      .filter((item) => !sort.startsWith("profit") || item.profit != null)
      .sort(sorts[sort]);
    return { ready: true, day: summary.day, total: rows.length, rows: rows.slice(0, Math.max(1, Math.min(50, Number(body.limit) || 20))) };
  }

  const shopProducts = async (body = {}) => {
    const afterSales = await load("afterSales");
    return shopSummary(body, false, (shop, options) => T.pickProducts(shop, { ...options, keys: Array.isArray(body.keys) ? body.keys : [], afterSales: afterSales.records || [] }));
  };
  const shopTodo = (body = {}) => shopSummary(body, false, T.todoShop);
  const shopDone = (body = {}) => update("shop", (state) => { T.markDone(state, { key: body.key, kinds: Array.isArray(body.kinds) ? body.kinds : [] }); return {}; });
  const shopCompare = (body = {}) => shopSummary(body, false, T.compareShop);
  async function shopSummary(body = {}, withItems = false, summarize = T.summarizeShop) {
    const [shop, catalog, rules, pricing, activity, flow, afterSales] = await Promise.all(["shop", "catalog", "rules", "pricing", "activity", "flow", "afterSales"].map(load));
    const entries = catalogEntries(catalog);
    const index = catalogIndex(entries);
    const needWeight = P.costsNeedWeight(costsOf(rules));
    return summarize(shop, {
      pricing: pricing.records || [],
      activity: activity.records || [],
      flow: flow.records || [],
      period: cleanText(body.period),
      withItems,
      mallId: /^\d+$/.test(cleanText(body.mallId)) ? cleanText(body.mallId) : "",
      profits: T.currentProfits({ pricing: pricing.records || [], activity: activity.records || [], flow: flow.records || [] }),
      returns: T.countReturns(afterSales.records || []),
      productOf: (row) => {
        const entry = entries[findEntryId(index, { ids: [row.productId], title: row.name, skus: [] })];
        if (!entry) return null;
        const missing = entryMissing(entry, needWeight);
        return { localProductId: `cost-${entry.id}`, missingCost: Boolean(missing.missingPrice || missing.missingWeight), cost: priceOrZero(entry.price), unitCost: unitCost(entry, row.siteId, rules), costAt: [entry.updatedAt, rules.costsAt].filter(Boolean).sort().pop() || "" };
      },
    });
  }

  // ---------- 中控台 ----------
  async function overview(body = {}) {
    const range = ["today", "yesterday", "7", "30", "90"].includes(String(body.range)) ? String(body.range) : "7";
    const days = range === "today" || range === "yesterday" ? 1 : Number(range);
    const [rules, catalog, pricing, activity, flow, afterSales, meta] = await Promise.all(
      ["rules", "catalog", "pricing", "activity", "flow", "afterSales", "meta"].map(load),
    );
    const needWeight = P.costsNeedWeight(costsOf(rules));
    const entries = Object.values(catalogEntries(catalog));
    let missingPrice = 0;
    let missingWeight = 0;
    for (const entry of entries) {
      const missing = entryMissing(entry, needWeight);
      if (missing.missingPrice) missingPrice += 1;
      else if (missing.missingWeight) missingWeight += 1;
    }
    const pricingSummary = P.summarizePricingRecords(pricing.records || [], {
      range,
      stats: P.pricingRecordStats({ records: pricing.records || [], recordStats: pricing.recordStats }),
      waitingOrderIds: P.pricingWaitingOrderIds(pricing.records || [], pricing.lastPreview?.createdAt,
        (pricing.lastPreviewSourceItems || []).map((item) => item?.priceOrderId), ""),
    });
    const activitySummary = A.summarizeActivityRecords(activity.records || [], { days });
    const flowSummary = F.summarizeFlowRecords(flow.records || [], { days });
    const afterSalesSummary = S.summarizeAfterSales(afterSales, { days });
    return {
      range,
      rulesReady: { pricing: Boolean(rules.pricing), activity: Boolean(rules.activity), flow: Boolean(rules.flow) },
      costs: { total: entries.length, missingPrice, missingWeight, needWeight },
      pricing: { totals: pricingSummary.totals, daily: pricingSummary.daily, byStore: pricingSummary.byStore },
      activity: { totals: activitySummary.totals },
      flow: { totals: flowSummary.totals },
      afterSales: {
        pending: S.pendingAfterSalesCount(afterSales),
        totals: afterSalesSummary.totals || null,
        syncs: S.normalizeAfterSalesState(afterSales).syncs,
      },
      pluginLastUsedAt: cleanText(meta.pluginLastUsedAt),
      lastRuns: plain(meta.lastRuns),
      lastPricingRows: (pricing.lastPreview?.rows || []).filter((row) => row.status === "missing_supply" || row.status === "missing_weight").length,
    };
  }

  function costRow(entry, needWeight) {
    const missing = entryMissing(entry, needWeight);
    return {
      id: entry.id,
      ids: entry.ids || [entry.id],
      title: entry.title,
      imageUrl: entry.imageUrl,
      stores: Object.values(plain(entry.stores)).filter(Boolean),
      price: priceOrZero(entry.price) || "",
      weight: gramsOrZero(entry.weight) || "",
      seenIn: entry.seenIn || [],
      lastSeenAt: entry.lastSeenAt || "",
      updatedAt: entry.updatedAt || "",
      missingPrice: missing.missingPrice,
      missingWeight: missing.missingWeight,
      skus: Object.values(plain(entry.skus)).map((sku) => ({
        skuId: sku.skuId,
        skuCode: sku.skuCode || "",
        spec: sku.spec || "",
        price: priceOrZero(sku.price) || "",
        weight: gramsOrZero(sku.weight) || "",
      })),
    };
  }

  async function costsList(body = {}) {
    const [rules, catalog] = await Promise.all([load("rules"), load("catalog")]);
    const needWeight = P.costsNeedWeight(costsOf(rules));
    const query = normalizeTitle(body.query);
    const filter = ["missing", "filled"].includes(body.filter) ? body.filter : "all";
    let rows = Object.values(catalogEntries(catalog)).map((entry) => costRow(entry, needWeight));
    const counts = {
      all: rows.length,
      missing: rows.filter((row) => row.missingPrice || row.missingWeight).length,
    };
    counts.filled = counts.all - counts.missing;
    if (filter === "missing") rows = rows.filter((row) => row.missingPrice || row.missingWeight);
    if (filter === "filled") rows = rows.filter((row) => !row.missingPrice && !row.missingWeight);
    if (query) {
      rows = rows.filter((row) => normalizeTitle(row.title).includes(query)
        || row.ids.some((id) => String(id).includes(query))
        || row.skus.some((sku) => normalizeTitle(sku.skuCode).includes(query)));
    }
    rows.sort((a, b) => Number(b.missingPrice || b.missingWeight) - Number(a.missingPrice || a.missingWeight)
      || String(b.lastSeenAt).localeCompare(String(a.lastSeenAt)));
    const pageSize = Math.max(10, Math.min(200, Number(body.pageSize) || 50));
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    const page = Math.max(1, Math.min(pages, Math.trunc(Number(body.page) || 1)));
    return { needWeight, counts, total: rows.length, page, pages, pageSize, rows: rows.slice((page - 1) * pageSize, page * pageSize) };
  }

  // changes: [{ id, price, weight, skus: [{ skuId, price, weight }] }]；空着就是清掉。
  async function costsSave(body = {}) {
    const changes = Array.isArray(body.changes) ? body.changes.slice(0, 2000) : [];
    for (const change of changes) {
      for (const [label, value, max] of [["进价", change.price, 100000], ["重量", change.weight, 100000]]) {
        if (value === "" || value == null) continue;
        const number = Number(value);
        if (!Number.isFinite(number) || number < 0 || number > max) throw fail(`${label}填得不对：${value}`);
      }
      for (const sku of Array.isArray(change.skus) ? change.skus : []) {
        for (const [label, value] of [["进价", sku.price], ["重量", sku.weight]]) {
          if (value === "" || value == null) continue;
          const number = Number(value);
          if (!Number.isFinite(number) || number < 0 || number > 100000) throw fail(`${label}填得不对：${value}`);
        }
      }
    }
    let saved = 0;
    await update("catalog", (catalog) => {
      const entries = catalogEntries(catalog);
      const at = nowIso();
      for (const change of changes) {
        const entry = entries[cleanText(change.id)];
        if (!entry) continue;
        if ("price" in change) entry.price = priceOrZero(change.price);
        if ("weight" in change) entry.weight = gramsOrZero(change.weight);
        for (const sku of Array.isArray(change.skus) ? change.skus : []) {
          const target = plain(entry.skus)[cleanText(sku.skuId)];
          if (!target) continue;
          if ("price" in sku) target.price = priceOrZero(sku.price);
          if ("weight" in sku) target.weight = gramsOrZero(sku.weight);
        }
        entry.updatedAt = at;
        saved += 1;
      }
      catalog.entries = entries;
    });
    return { saved };
  }

  // 表格导入：每行 { key（商品编号 / SKU 货号 / 商品标题）, price, weight }。按 SKU 货号对上的只改那个 SKU。
  async function costsImport(body = {}) {
    const rows = Array.isArray(body.rows) ? body.rows.slice(0, 20000) : [];
    let matched = 0;
    const unmatched = [];
    await update("catalog", (catalog) => {
      const entries = catalogEntries(catalog);
      const index = catalogIndex(entries);
      const at = nowIso();
      for (const row of rows) {
        const key = cleanText(row.key);
        const price = priceOrZero(row.price);
        const weight = gramsOrZero(row.weight);
        if (!key || (!price && !weight)) continue;
        const entryId = index.byId.get(key);
        if (entryId) {
          const entry = entries[entryId];
          if (price) entry.price = price;
          if (weight) entry.weight = weight;
          entry.updatedAt = at;
          matched += 1;
          continue;
        }
        const skuHits = index.bySkuCode.get(key.toLowerCase());
        if (skuHits && skuHits.size) {
          for (const id of skuHits) {
            const entry = entries[id];
            for (const sku of Object.values(plain(entry.skus))) {
              if (cleanText(sku.skuCode).toLowerCase() !== key.toLowerCase()) continue;
              if (price) sku.price = price;
              if (weight) sku.weight = weight;
            }
            entry.updatedAt = at;
          }
          matched += 1;
          continue;
        }
        const titleHits = index.byTitle.get(normalizeTitle(key));
        if (titleHits && titleHits.size === 1) {
          const entry = entries[[...titleHits][0]];
          if (price) entry.price = price;
          if (weight) entry.weight = weight;
          entry.updatedAt = at;
          matched += 1;
          continue;
        }
        if (unmatched.length < 50) unmatched.push(key);
      }
      catalog.entries = entries;
    });
    return { matched, unmatchedCount: rows.length - matched, unmatched };
  }

  async function costsRemove(body = {}) {
    const ids = new Set((Array.isArray(body.ids) ? body.ids : []).map(cleanText));
    let removed = 0;
    await update("catalog", (catalog) => {
      const entries = catalogEntries(catalog);
      for (const id of ids) if (entries[id]) { delete entries[id]; removed += 1; }
      catalog.entries = entries;
    });
    return { removed };
  }

  async function rulesGet() {
    const [rules, pricing] = await Promise.all([load("rules"), load("pricing")]);
    return {
      pricing: rules.pricing ? { configured: true, ...pricingRuleSummary(rules.pricing) } : { configured: false },
      activity: activityRuleSummary(rules),
      flow: flowRuleSummary(rules),
      knownSites: knownSites(pricing, rules),
    };
  }

  // 三套规则一起存（规则页只有一个保存按钮）。核价规则必填；报活动、流量加速可以关掉（传 null）。
  async function rulesSave(body = {}) {
    const previous = await load("rules");
    const pricingRule = validatePricingRule(plain(body.pricing));
    const activityRule = body.activity === null ? null : validateActivityRule(plain(body.activity), previous.activity);
    const flowRule = body.flow === null ? null : validateFlowRule(plain(body.flow));
    await update("rules", (rules) => {
      // 进价外的成本改了，以前成交的要按新成本重算赚多少。
      if (JSON.stringify(rules.pricing?.costs) !== JSON.stringify(pricingRule.costs)) rules.costsAt = nowIso();
      rules.pricing = pricingRule;
      rules.activity = activityRule;
      rules.flow = flowRule;
      rules.updatedAt = nowIso();
    });
    // 规则变了，之前算好的报名单、加速单作废，要在插件里重新读。
    await update("activity", (state) => { state.lastPreview = null; });
    await update("flow", (state) => { state.lastPreview = null; });
    return rulesGet();
  }

  async function recordsPricing(body = {}) {
    const pricing = await load("pricing");
    const mallId = /^\d+$/.test(cleanText(body.mallId)) ? cleanText(body.mallId) : "";
    return P.summarizePricingRecords(pricing.records || [], {
      range: cleanText(body.range),
      days: Number(body.days || 30),
      mallId,
      stats: P.pricingRecordStats({ records: pricing.records || [], recordStats: pricing.recordStats }),
      waitingOrderIds: P.pricingWaitingOrderIds(pricing.records || [], pricing.lastPreview?.createdAt,
        (pricing.lastPreviewSourceItems || []).map((item) => item?.priceOrderId), mallId),
    });
  }

  // 中控台选的时段（today / yesterday / 7 / 30）换成北京时间的自然日区间；没选就返回 null，按 days 算。
  function dayRange(range) {
    const key = cleanText(range);
    if (!["today", "yesterday", "7", "30"].includes(key)) return null;
    const today = T.beijingDay(Date.now());
    const to = key === "yesterday" ? T.addDays(today, -1) : today;
    const from = key === "today" || key === "yesterday" ? to : T.addDays(today, 1 - Number(key));
    const dayOf = (at) => (Number.isFinite(Date.parse(at || "")) ? T.beijingDay(Date.parse(at)) : "");
    return { from, to, dayOf, inRange: (at) => { const day = dayOf(at); return day >= from && day <= to; } };
  }

  // 每天各种结果有几个，没做的日子补 0。
  function dailyOutcomes(records, span, mallId) {
    const days = new Map();
    for (let day = span.from; day <= span.to; day = T.addDays(day, 1)) days.set(day, { day, success: 0, other: 0 });
    for (const record of records) {
      if (mallId && record.mallId !== mallId) continue;
      const entry = days.get(span.dayOf(record.at));
      if (entry) entry[record.outcome === "success" ? "success" : "other"] += 1;
    }
    return [...days.values()];
  }

  async function recordsActivity(body = {}) {
    const state = await load("activity");
    const records = state.records || [];
    const mallId = /^\d+$/.test(cleanText(body.mallId)) ? cleanText(body.mallId) : "";
    const span = dayRange(body.range);
    const summary = A.summarizeActivityRecords(records, { days: Number(body.days || 30), mallId, inRange: span?.inRange });
    if (!span) return summary;
    const byActivity = new Map();
    for (const record of records) {
      if ((mallId && record.mallId !== mallId) || !span.inRange(record.at)) continue;
      const entry = byActivity.get(record.activityKey) || { key: record.activityKey, name: record.activityName || "没名字的活动", success: 0, other: 0, profit: 0 };
      if (record.outcome === "success") { entry.success += 1; entry.profit += Number(record.profit) || 0; } else entry.other += 1;
      byActivity.set(record.activityKey, entry);
    }
    return {
      ...summary,
      daily: dailyOutcomes(records, span, mallId),
      byActivity: [...byActivity.values()].map(({ profit, ...entry }) => ({ ...entry, avgProfit: entry.success ? money2(profit / entry.success) : 0 })).sort((a, b) => b.success - a.success),
    };
  }

  async function recordsFlow(body = {}) {
    const state = await load("flow");
    const mallId = /^\d+$/.test(cleanText(body.mallId)) ? cleanText(body.mallId) : "";
    const records = state.records || [];
    const span = dayRange(body.range);
    const summary = F.summarizeFlowRecords(records, { days: Number(body.days || 30), mallId, inRange: span?.inRange });
    return span ? { ...summary, daily: dailyOutcomes(records, span, mallId) } : summary;
  }

  async function afterSalesSummary(body = {}) {
    const state = await load("afterSales");
    const mallId = /^\d+$/.test(cleanText(body.mallId)) ? cleanText(body.mallId) : "";
    const range = cleanText(body.range);
    return S.summarizeAfterSales(state, {
      days: range === "today" || range === "yesterday" ? 1 : Number(range || body.days || 30),
      shiftDays: range === "yesterday" ? 1 : 0,
      mallId,
      country: cleanText(body.country).slice(0, 40),
      reason: cleanText(body.reason).slice(0, 20),
    });
  }

  // 备份：把全部数据导出成一个文件，换电脑或重装插件时再导回来。
  async function dataExport() {
    const names = ["rules", "catalog", "pricing", "activity", "flow", "afterSales", "shop", "meta"];
    const values = await Promise.all(names.map(load));
    const data = Object.fromEntries(names.map((name, index) => [name, values[index]]));
    // 上次读到的待核价原始数据很大，也没必要带走。
    data.pricing = { ...data.pricing, lastPreview: null, lastPreviewSourceItems: [] };
    data.activity = { ...data.activity, lastPreview: null };
    data.flow = { ...data.flow, lastPreview: null };
    return { app: "temu-ops-free", version: DATA_VERSION, exportedAt: nowIso(), data };
  }

  async function dataImport(body = {}) {
    const file = plain(body.file);
    if (file.app !== "temu-ops-free" || !file.data || typeof file.data !== "object") throw fail("这不是本插件导出的备份文件");
    const names = ["rules", "catalog", "pricing", "activity", "flow", "afterSales", "shop", "meta"];
    for (const name of names) await save(name, plain(file.data[name]));
    await save("jobs", {});
    return { ok: true, products: Object.keys(catalogEntries(plain(file.data.catalog))).length };
  }

  const routes = {
    "/api/saas/plugin/temu-pricing/preview": pricingPreview,
    "/api/saas/plugin/temu-pricing/plan": pricingPlan,
    "/api/saas/plugin/temu-pricing/result": pricingResult,
    "/api/saas/plugin/temu-activity/preview": activityPreview,
    "/api/saas/plugin/temu-activity/plan": activityPlan,
    "/api/saas/plugin/temu-activity/result": activityResult,
    "/api/saas/plugin/temu-flow/match": flowMatch,
    "/api/saas/plugin/temu-flow/preview": flowPreview,
    "/api/saas/plugin/temu-flow/plan": flowPlan,
    "/api/saas/plugin/temu-flow/result": flowResult,
    "/api/saas/plugin/temu-after-sales/known": afterSalesKnown,
    "/api/saas/plugin/temu-after-sales/result": afterSalesResult,
    "/api/saas/plugin/temu-shop/result": shopResult,
    "shop.summary": (body) => shopSummary(body),
    "shop.todo": (body) => shopTodo(body),
    "shop.done": shopDone,
    "shop.compare": (body) => shopCompare(body),
    "shop.products": (body) => shopProducts(body),
    "ask.products": askProducts,
    "overview": overview,
    "costs.list": costsList,
    "costs.save": costsSave,
    "costs.import": costsImport,
    "costs.remove": costsRemove,
    "rules.get": rulesGet,
    "rules.save": rulesSave,
    "records.pricing": recordsPricing,
    "records.activity": recordsActivity,
    "records.flow": recordsFlow,
    "afterSales.summary": afterSalesSummary,
    "data.export": dataExport,
    "data.import": dataImport,
  };

  // 读的操作不排队；改数据的排队一个一个来。
  const readOnly = new Set(["overview", "shop.summary", "shop.todo", "shop.compare", "shop.products", "ask.products", "costs.list", "rules.get", "records.pricing", "records.activity", "records.flow", "afterSales.summary", "data.export", "/api/saas/plugin/temu-after-sales/known"]);

  async function call(path, body = {}) {
    const handler = routes[path];
    if (!handler) throw fail(`不支持的操作：${path}`);
    const result = readOnly.has(path) ? await handler(plain(body)) : await exclusive(() => handler(plain(body)));
    return { success: true, ...result };
  }

  return { call, catalogProducts, registerSeen };
}

// 插件里用 chrome.storage.local；Node 测试里传一个内存版。
function chromeStorage() {
  return {
    get: (keys) => chrome.storage.local.get(keys),
    set: (values) => chrome.storage.local.set(values),
  };
}

function memoryStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    async get(keys) { return Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, structuredClone(data[key])])); },
    async set(values) { for (const [key, value] of Object.entries(values)) data[key] = structuredClone(value); },
  };
}

const api = { createEngine, chromeStorage, memoryStorage };
if (isNode) module.exports = api;
else globalThis.OpsEngine = api;
})();
