(function () {
const { createHash, randomUUID } = typeof module !== "undefined" && module.exports ? require("./shim.js") : globalThis.OpsShim;
// 插件里的商品都是完整的，直接按路径取值。
function peekProductHeavy(product, heavyKey, ...subKeys) {
  let value = product?.[heavyKey];
  for (const key of subKeys) value = value?.[key];
  return value;
}

const PRICING_METHODS = new Set(["profit_rate", "fixed_markup", "fixed_declared"]);
const PRICING_MODES = new Set(["full", "half"]);
const SOURCE_FILTERS = new Set(["", "1688", "淘宝", "拼多多", "Temu", "图片上传"]);
const AUTOMATIC_INTERVAL_MINUTES = new Set([5, 10, 30, 60]);
const ACTIONABLE_STATUSES = new Set(["agree", "reprice", "reject"]);
const PRICING_PREVIEW_POLICY_VERSION = "manual-cost-floor-v4";
// 明细最多 6000 条，超了先丢最旧的重报记录（同意、拒绝留着给“换图重做”和按类目看通过率用）。
// 页面上的总数、每天的数改看 recordStats（提交时累加），不再从明细里数——一次提交几千张时明细装不下。
const PRICING_RECORD_LIMIT = 6000;
const PRICING_STATS_DAYS = 400;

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

function normalizePricingConfig(input = {}) {
  const method = PRICING_METHODS.has(input.method) ? input.method : "profit_rate";
  const pricingMode = PRICING_MODES.has(input.pricingMode) ? input.pricingMode : "half";
  const sourceFilter = SOURCE_FILTERS.has(cleanText(input.sourceFilter)) ? cleanText(input.sourceFilter) : "";
  const defaultValue = method === "profit_rate" ? 18 : method === "fixed_markup" ? 2 : 36;
  const value = Math.max(0, money(input.value, defaultValue));
  const maxRetries = Math.max(1, Math.min(20, Math.floor(Number(input.maxRetries) || 3)));
  const finalAction = "reject";
  const configured = input.configured === true;
  const costs = normalizePricingCosts(input.costs);
  const autoIntervalMinutes = AUTOMATIC_INTERVAL_MINUTES.has(Number(input.autoIntervalMinutes))
    ? Number(input.autoIntervalMinutes)
    : 10;
  const spuIds = Array.from(new Set(
    (Array.isArray(input.spuIds) ? input.spuIds : cleanText(input.spuIds).split(/[,，\s]+/))
      .map(cleanText)
      .filter((item) => /^\d+$/.test(item)),
  ));
  return {
    mallId: /^\d+$/.test(cleanText(input.mallId)) ? cleanText(input.mallId) : "",
    pricingMode,
    method,
    value,
    maxRetries,
    finalAction,
    configured,
    // 客户手动“一键核价、先看再提交”，不定时自动提交。
    automaticEnabled: false,
    autoIntervalMinutes,
    sourceFilter,
    spuIds,
    costs,
  };
}

// 每件成本 = 采集价 + 每件运费 + 每公斤运费 × 包装重量 + 包装费 + 杂费 + 客户自己加的成本项。
// 成本项：客户自己起名（包装费、打包费、快递费……），每项是“每件固定几元”或“采集价的百分之几”。
// 头程运费按重量算，加“每公斤几元”（per_kg），每件 = 单价 × 这件的包装重量；缺重量的商品不核。
const COST_ITEM_KINDS = new Set(["fixed", "percent", "per_kg"]);
const COST_ITEM_LIMIT = 12;

function normalizeCostItems(input) {
  return (Array.isArray(input) ? input : [])
    .map((item) => {
      const source = item && typeof item === "object" ? item : {};
      const kind = COST_ITEM_KINDS.has(source.kind) ? source.kind : "fixed";
      const max = kind === "percent" ? 100 : 100000;
      return {
        name: cleanText(source.name).slice(0, 20),
        kind,
        value: Math.max(0, Math.min(max, money(source.value, 0))),
      };
    })
    .filter((item) => item.name && item.value > 0)
    .slice(0, COST_ITEM_LIMIT);
}

// 按站点算头程运费：Temu 半托每张核价单只挂一个站点，各站点头程每公斤不同。
// 只有头程运费分站点，其他成本各站点共用；没填的站点用原来的头程运费。
const SITE_FREIGHT_LIMIT = 80;

function normalizeSiteFreight(input) {
  const seen = new Set();
  return (Array.isArray(input) ? input : [])
    .map((entry) => {
      const source = entry && typeof entry === "object" ? entry : {};
      return {
        siteId: cleanText(source.siteId),
        siteName: cleanText(source.siteName).slice(0, 20),
        perKg: Math.max(0, Math.min(100000, money(source.perKg, 0))),
      };
    })
    .filter((entry) => /^\d+$/.test(entry.siteId) && entry.perKg > 0 && !seen.has(entry.siteId) && seen.add(entry.siteId))
    .slice(0, SITE_FREIGHT_LIMIT);
}

function normalizePricingCosts(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const fee = (value) => Math.max(0, Math.min(100000, money(value, 0)));
  const siteFreight = normalizeSiteFreight(source.siteFreight);
  return {
    shippingFee: fee(source.shippingFee),
    shippingPerKg: fee(source.shippingPerKg),
    packagingFee: fee(source.packagingFee),
    otherFee: fee(source.otherFee),
    items: normalizeCostItems(source.items),
    ...(siteFreight.length ? { siteFreight } : {}),
  };
}

// 这个站点填了头程运费，就把成本里的头程（名字带“头程”的按重量项；没有就第一个按重量项）换成这个站点的每公斤价；
// 成本里没有按重量项就补一项“头程运费”。没填的站点原样返回。
function costsForSite(costs = {}, siteId = "") {
  const entry = (Array.isArray(costs.siteFreight) ? costs.siteFreight : []).find((item) => item.siteId === cleanText(siteId));
  if (!entry) return costs;
  const items = Array.isArray(costs.items) ? costs.items : [];
  let target = items.findIndex((item) => item.kind === "per_kg" && /头程/.test(item.name));
  if (target < 0) target = items.findIndex((item) => item.kind === "per_kg");
  if (target < 0 && Number(costs.shippingPerKg) > 0) return { ...costs, shippingPerKg: entry.perKg };
  const nextItems = target >= 0
    ? items.map((item, index) => (index === target ? { ...item, value: entry.perKg } : item))
    : [...items, { name: "头程运费", kind: "per_kg", value: entry.perKg }];
  return { ...costs, items: nextItems };
}

function costItemsAmount(items = [], supply = 0, weightGrams = 0) {
  return (Array.isArray(items) ? items : []).reduce((sum, item) => sum + (item.kind === "percent"
    ? (supply * item.value) / 100
    : item.kind === "per_kg"
      ? (item.value * weightGrams) / 1000
      : item.value), 0);
}

// 有按重量算的成本时，没有包装重量的 SKU 算不出成本，要跳过。
function costsNeedWeight(costs = {}) {
  return Number(costs.shippingPerKg) > 0
    || (Array.isArray(costs.items) ? costs.items : []).some((item) => item.kind === "per_kg" && item.value > 0);
}

// 给客户看的成本公式，例如“采集价 + 包装费 ¥2 + 快递费 ¥3 + 损耗 3%采集价”。
function costFormulaText(costs = {}) {
  const parts = ["进价"];
  const yuan = (value) => `¥${Number(value).toFixed(2).replace(/\.00$/, "")}`;
  if (costs.shippingFee) parts.push(`运费包装等 ${yuan(costs.shippingFee)}`);
  if (costs.shippingPerKg) parts.push(`每公斤运费 ${yuan(costs.shippingPerKg)}`);
  if (costs.packagingFee) parts.push(`包装费 ${yuan(costs.packagingFee)}`);
  if (costs.otherFee) parts.push(`杂费 ${yuan(costs.otherFee)}`);
  for (const item of costs.items || []) {
    parts.push(item.kind === "percent"
      ? `${item.name} ${item.value}%进价`
      : item.kind === "per_kg"
        ? `${item.name} ${yuan(item.value)}/公斤×重量`
        : `${item.name} ${yuan(item.value)}`);
  }
  return parts.join(" + ");
}

function packageWeightGrams(value) {
  const text = cleanText(value).toLowerCase();
  if (!text) return 0;
  const number = Number(text.replace(/[^\d.]/g, ""));
  if (!Number.isFinite(number) || number <= 0) return 0;
  return /kg|公斤|千克/.test(text) ? number * 1000 : number;
}

function skuPackageWeightGrams(product, row) {
  const raw = row?.raw && typeof row.raw === "object" ? row.raw : {};
  const candidates = [
    row?.packageWeight,
    raw.packageWeight,
    raw.weightGram,
    raw.weightG,
    raw["包装重量"],
  ];
  for (const candidate of candidates) {
    const grams = packageWeightGrams(candidate);
    if (grams) return Number(grams.toFixed(1));
  }
  const productWeight = cleanText(product?.aiResult?.packageSize?.weight);
  if (productWeight) {
    // 商品级包装重量按公斤保存（例如 0.25）。
    const grams = /g$/i.test(productWeight) && !/kg$/i.test(productWeight)
      ? packageWeightGrams(productWeight)
      : packageWeightGrams(`${productWeight.replace(/kg$/i, "")}kg`);
    if (grams) return Number(grams.toFixed(1));
  }
  return 0;
}

function skuCostBreakdown(supplyPrice, weightGrams, costs = {}) {
  const supply = positiveMoney(supplyPrice);
  const weightShipping = costs.shippingPerKg && weightGrams ? (costs.shippingPerKg * weightGrams) / 1000 : 0;
  const shipping = money((costs.shippingFee || 0) + weightShipping);
  const extra = money((costs.packagingFee || 0) + (costs.otherFee || 0) + costItemsAmount(costs.items, supply, weightGrams));
  return {
    shippingCost: shipping,
    extraCost: extra,
    totalCost: supply ? money(supply + shipping + extra) : 0,
  };
}

function pricingConfigKey(mallId, pricingMode) {
  return `${cleanText(mallId) || "current"}:${PRICING_MODES.has(pricingMode) ? pricingMode : "half"}`;
}

function pricingConfigForDetectedStore(configs = {}, requestedConfig = {}, mallId = "", pricingMode = "half", options = {}) {
  const detectedMallId = /^\d+$/.test(cleanText(mallId)) ? cleanText(mallId) : "";
  const detectedMode = PRICING_MODES.has(pricingMode) ? pricingMode : "half";
  const detectedKey = pricingConfigKey(detectedMallId, detectedMode);
  const storedInput = configs && typeof configs[detectedKey] === "object" ? configs[detectedKey] : null;
  const stored = storedInput
    ? normalizePricingConfig({
        ...storedInput,
        mallId: detectedMallId,
        pricingMode: detectedMode,
        configured: storedInput.configured !== false,
      })
    : null;
  const requested = normalizePricingConfig(requestedConfig);
  const requestedMatches = Boolean(
    requested.mallId
    && pricingConfigKey(requested.mallId, requested.pricingMode) === detectedKey,
  );
  if (options.automatic !== true && requestedMatches) {
    return normalizePricingConfig({
      ...requestedConfig,
      mallId: detectedMallId,
      pricingMode: detectedMode,
      configured: requestedConfig.configured === true || stored?.configured === true,
    });
  }
  return stored || normalizePricingConfig({ mallId: detectedMallId, pricingMode: detectedMode });
}

function pricingAutomaticRunDue(config = {}, lastRunAt = "", nowMs = Date.now()) {
  const normalized = normalizePricingConfig(config);
  if (!normalized.configured || !normalized.automaticEnabled) return false;
  const lastRunMs = Date.parse(lastRunAt || "");
  if (!Number.isFinite(lastRunMs)) return true;
  return lastRunMs <= Number(nowMs) - normalized.autoIntervalMinutes * 60 * 1000;
}

function supplyOverrideKey(mallId, pricingMode, priceOrderId, skuId = "") {
  return [cleanText(mallId), PRICING_MODES.has(pricingMode) ? pricingMode : "half", cleanText(priceOrderId), cleanText(skuId) || "all"].join(":");
}

function pricingRoundKey(mallId, pricingMode, priceOrderId) {
  return [cleanText(mallId), PRICING_MODES.has(pricingMode) ? pricingMode : "half", cleanText(priceOrderId)].join(":");
}

function rememberConfirmedPricingRounds(rounds = {}, decisions = [], appliedIds = [], mallId = "", pricingMode = "half") {
  const next = rounds && typeof rounds === "object" ? rounds : {};
  const applied = new Set((Array.isArray(appliedIds) ? appliedIds : []).map(cleanText));
  for (const decision of Array.isArray(decisions) ? decisions : []) {
    if (decision?.action !== "reprice" || !applied.has(cleanText(decision.id))) continue;
    const key = pricingRoundKey(mallId, pricingMode, decision.priceOrderId);
    next[key] = Math.max(Number(next[key] || 0), Number(decision.round || 0));
  }
  return next;
}

function normalizeIdentifier(value) {
  return cleanText(value).toLowerCase();
}

function normalizeTitle(value) {
  return normalizeIdentifier(value).replace(/[\s\p{P}\p{S}]+/gu, "");
}

function miaoshouItemNum(value) {
  const source = cleanText(value).normalize("NFKC");
  if (!source) return "";
  const containsPlatformWord = ["temu", "pddkj", "pinduoduo", "拼多多"]
    .some((word) => source.toLowerCase().includes(word));
  if (!containsPlatformWord && /^[A-Za-z0-9._-]{1,80}$/.test(source)) return source;
  const fingerprint = createHash("sha256").update(source).digest("hex").slice(0, 16).toUpperCase();
  return `KUKU-${fingerprint}`;
}

// 按货号找本地商品要把这位客户的全部商品过一遍，只看采集资料里的几个编号。
// 老商品的这几个小值单独留在内存（见 cold-product-stub.cjs 的登记表），不为找一件商品把前面的全读回来。
function productIdentifiers(product = {}) {
  const values = [
    product.id,
    product.localProductId,
    product.itemNum,
    product.miaoshouItemNum,
    ...(Array.isArray(product.dianxiaomiPlatformProductIds) ? product.dianxiaomiPlatformProductIds : []),
    peekProductHeavy(product, "rawCollectResult", "spuId"),
    peekProductHeavy(product, "rawCollectResult", "productId"),
    peekProductHeavy(product, "rawCollectResult", "unified", "spu", "spuId"),
    peekProductHeavy(product, "rawCollectResult", "unified", "spu", "productId"),
    peekProductHeavy(product, "rawCollectResult", "unified", "spu", "externalProductId"),
    peekProductHeavy(product, "rawCollectResult", "meta", "spuId"),
    peekProductHeavy(product, "rawCollectResult", "meta", "productId"),
  ];
  return new Set(values.flatMap((value) => [value, miaoshouItemNum(value)]).map(normalizeIdentifier).filter(Boolean));
}

function pricingProductSourceUrl(product = {}) {
  const raw = product.rawCollectResult && typeof product.rawCollectResult === "object" ? product.rawCollectResult : {};
  return cleanText(
    product.sourceUrl
    || raw?.unified?.spu?.productUrl
    || raw?.unified?.spu?.externalProductUrl
    || raw.sourceUrl
    || raw?.rows?.[0]?.["商品链接"]
    || raw?.rows?.[0]?.["站外产品链接"]
  );
}

function pricingProductSource(product = {}) {
  const raw = product.rawCollectResult && typeof product.rawCollectResult === "object" ? product.rawCollectResult : {};
  const platform = cleanText(raw.platform || raw.source || raw?.meta?.platform || raw?.meta?.rawCollectPlatform);
  const sourceUrl = pricingProductSourceUrl(product);
  if (/1688/i.test(platform) || /1688\.com/i.test(sourceUrl)) return "1688";
  if (/淘宝|taobao|tmall/i.test(platform) || /(?:taobao|tmall)\.com/i.test(sourceUrl)) return "淘宝";
  if (/拼多多|pinduoduo|\bpdd\b/i.test(platform) || /(?:yangkeduo|pinduoduo)\.com/i.test(sourceUrl)) return "拼多多";
  if (/temu/i.test(platform) || /temu\.com/i.test(sourceUrl)) return "Temu";
  return cleanText(product.source) || "无采集记录";
}

function sourceMatchesFilter(product, sourceFilter) {
  if (!sourceFilter) return true;
  return pricingProductSource(product) === sourceFilter;
}

function productTitles(product = {}) {
  return [
    product.rawTitle,
    product.title,
    peekProductHeavy(product, "aiResult", "chineseTitle"),
    peekProductHeavy(product, "aiResult", "englishTitle"),
  ].map(normalizeTitle).filter(Boolean);
}

// 找本地商品先建索引。原来每找一个 Temu 商品都把这位客户的全部本地商品（连每条规格）从头比一遍，
// 大店一次核价要比上千万次：线上一位客户点核价后主线程满跑 16 分钟，全站接口不通，只能重启。
// 索引按“这一批商品 + 来源筛选”建一次，这一段同步代码跑完就丢（下一次请求重新建，不会用到旧数据）。
// 结果和逐个比完全相同（同一个货号先到先得；SKU 货号、标题仍是“只对上一件才算”）。TEMU_LOCAL_PRODUCT_INDEX=0 退回逐个比。
const localProductIndexes = new WeakMap();
const localProductIndexEnabled = () => !["0", "false", "off"].includes("".trim().toLowerCase());
function localProductIndex(products, sourceFilter) {
  let bySource = localProductIndexes.get(products);
  if (!bySource) {
    bySource = new Map();
    localProductIndexes.set(products, bySource);
    queueMicrotask(() => localProductIndexes.delete(products));
  }
  let index = bySource.get(sourceFilter);
  if (!index) {
    const candidates = products.filter((product) => sourceMatchesFilter(product, sourceFilter));
    let byIdentifier = null, bySkuCode = null, byTitle = null;
    const positions = (map, key, position) => { const list = map.get(key); if (list) list.push(position); else map.set(key, [position]); };
    index = {
      candidates,
      // 货号 → 第一件带这个货号的商品
      byIdentifier() {
        if (!byIdentifier) {
          byIdentifier = new Map();
          for (const product of candidates) for (const value of productIdentifiers(product)) if (!byIdentifier.has(value)) byIdentifier.set(value, product);
        }
        return byIdentifier;
      },
      // SKU 货号 → 带这个货号的商品在 candidates 里的位置（同一件只记一次）
      bySkuCode() {
        if (!bySkuCode) {
          bySkuCode = new Map();
          candidates.forEach((product, position) => {
            const seen = new Set();
            for (const row of Array.isArray(product?.rows) ? product.rows : []) for (const value of cachedRowIdentifiers(row)) {
              if (seen.has(value)) continue;
              seen.add(value);
              positions(bySkuCode, value, position);
            }
          });
        }
        return bySkuCode;
      },
      // 标题 → 用这个标题的商品在 candidates 里的位置（同一件只记一次）
      byTitle() {
        if (!byTitle) {
          byTitle = new Map();
          candidates.forEach((product, position) => { for (const title of new Set(productTitles(product))) positions(byTitle, title, position); });
        }
        return byTitle;
      },
    };
    bySource.set(sourceFilter, index);
  }
  return index;
}
function onlyMatch(index, map, wanted) {
  const matched = new Set();
  for (const value of wanted) for (const position of map.get(value) || []) {
    matched.add(position);
    if (matched.size > 1) return null;
  }
  return matched.size === 1 ? index.candidates[matched.values().next().value] : null;
}

function findLocalProduct(itemsInput = [], products = [], sourceFilter = "") {
  if (!localProductIndexEnabled() || !Array.isArray(products)) return findLocalProductByScan(itemsInput, products, sourceFilter);
  const items = Array.isArray(itemsInput) ? itemsInput : [itemsInput];
  const index = localProductIndex(products, sourceFilter);
  for (const item of items) {
    const spuId = normalizeIdentifier(item?.spuId);
    if (!spuId) continue;
    const exact = index.byIdentifier().get(spuId);
    if (exact) return exact;
  }

  const wantedSkuCodes = new Set(items.map((item) => normalizeIdentifier(item?.skuCode)).filter(Boolean));
  if (wantedSkuCodes.size) {
    const skuMatch = onlyMatch(index, index.bySkuCode(), wantedSkuCodes);
    if (skuMatch) return skuMatch;
  }

  const wantedTitles = new Set(items.map((item) => normalizeTitle(item?.productName)).filter(Boolean));
  if (!wantedTitles.size) return null;
  return onlyMatch(index, index.byTitle(), wantedTitles);
}

// 原来的逐个比（开关关掉时用，测试里拿它对照）。
function findLocalProductByScan(itemsInput = [], products = [], sourceFilter = "") {
  const items = Array.isArray(itemsInput) ? itemsInput : [itemsInput];
  const candidates = products.filter((product) => sourceMatchesFilter(product, sourceFilter));
  for (const item of items) {
    const spuId = normalizeIdentifier(item?.spuId);
    if (!spuId) continue;
    const exact = candidates.find((product) => productIdentifiers(product).has(spuId));
    if (exact) return exact;
  }

  const wantedSkuCodes = new Set(items.map((item) => normalizeIdentifier(item?.skuCode)).filter(Boolean));
  if (wantedSkuCodes.size) {
    const skuMatches = candidates.filter((product) => (Array.isArray(product?.rows) ? product.rows : [])
      .some((row) => [...wantedSkuCodes].some((value) => rowIdentifiers(row).has(value))));
    if (skuMatches.length === 1) return skuMatches[0];
  }

  const wantedTitles = new Set(items.map((item) => normalizeTitle(item?.productName)).filter(Boolean));
  if (!wantedTitles.size) return null;
  const titleMatches = candidates.filter((product) => productTitles(product).some((title) => wantedTitles.has(title)));
  return titleMatches.length === 1 ? titleMatches[0] : null;
}

function rowIdentifiers(row = {}) {
  const raw = row.raw && typeof row.raw === "object" ? row.raw : {};
  const values = [
    row.id,
    row.itemNum,
    row.miaoshouItemNum,
    row.skuCode,
    raw.skuId,
    raw.productSkuId,
    raw.itemNum,
    raw.skuCode,
    raw["SKU货号"],
    raw["SKU编码"],
  ];
  return new Set(values.flatMap((value) => [value, miaoshouItemNum(value)]).map(normalizeIdentifier).filter(Boolean));
}

// 找规格时每一行的编码（要算货号摘要）在这一段同步代码里只算一次。原来每个 Temu SKU 都把这件商品全部规格重算一遍，
// 线上一位大店客户（2 万条待核价、2620 件商品）一次核价同步算 16 秒，全站跟着卡。和 localProductIndexes 一样跑完就丢，不会用到旧数据。
let rowIdentifierCache = new WeakMap();
let rowIdentifierCacheClearQueued = false;
function cachedRowIdentifiers(row) {
  if (!row || typeof row !== "object") return rowIdentifiers(row || {});
  let identifiers = rowIdentifierCache.get(row);
  if (!identifiers) {
    identifiers = rowIdentifiers(row);
    rowIdentifierCache.set(row, identifiers);
    if (!rowIdentifierCacheClearQueued) {
      rowIdentifierCacheClearQueued = true;
      queueMicrotask(() => { rowIdentifierCache = new WeakMap(); rowIdentifierCacheClearQueued = false; });
    }
  }
  return identifiers;
}

function findLocalSkuRow(product, item = {}) {
  const rows = Array.isArray(product?.rows) ? product.rows : [];
  const wanted = [item.skuId, item.rawSkuId, item.skuCode].map(normalizeIdentifier).filter(Boolean);
  if (wanted.length) {
    const exact = rows.find((row) => wanted.some((value) => cachedRowIdentifiers(row).has(value)));
    if (exact) return exact;
  }
  return rows.length === 1 ? rows[0] : null;
}

function collectedSupplyPrice(product, row) {
  const rowRaw = row?.raw && typeof row.raw === "object" ? row.raw : {};
  const productRaw = product?.rawCollectResult && typeof product.rawCollectResult === "object" ? product.rawCollectResult : {};
  const productSpu = productRaw?.unified?.spu && typeof productRaw.unified.spu === "object" ? productRaw.unified.spu : {};
  const candidates = [
    row?.collectedPrice,
    row?.sourcePrice,
    row?.supplyPrice,
    rowRaw.supplyPrice,
    rowRaw.sourcePrice,
    rowRaw.collectPrice,
    rowRaw.collectedPrice,
    rowRaw.offerPrice,
    rowRaw["SKU价格"],
    rowRaw.priceFormulaBase,
    rowRaw.skuPrice,
    rowRaw.price,
    product?.collectedPrice,
    product?.sourcePrice,
    product?.supplyPrice,
    productRaw.supplyPrice,
    productRaw.sourcePrice,
    productRaw.collectPrice,
    productRaw.collectedPrice,
    productRaw.offerPrice,
    productSpu.supplyPrice,
    productSpu.sourcePrice,
    productSpu.collectPrice,
    productSpu.collectedPrice,
    productSpu.offerPrice,
    productSpu.price,
  ];
  for (const candidate of candidates) {
    const value = positiveMoney(candidate);
    if (value) return value;
  }
  // 对不上 SKU 行时（客户在 Temu 用自己编的 SKU 编码，本地是空的），
  // 这件商品各规格的采集价都一样就用这个价；价格不一样的仍算缺采集价，留在异常里让客户手填。
  if (!row) {
    const rows = Array.isArray(product?.rows) ? product.rows : [];
    const prices = new Set(rows.map((entry) => (entry && typeof entry === "object" ? collectedSupplyPrice({}, entry) : 0)));
    if (rows.length && prices.size === 1) {
      const [only] = prices;
      if (only) return only;
    }
  }
  return 0;
}

function buildPricingSupplyCatalogEntry(product = {}, metadata = {}) {
  const raw = product.rawCollectResult && typeof product.rawCollectResult === "object" ? product.rawCollectResult : {};
  const productId = cleanText(product.localProductId || product.id);
  const productItemNum = miaoshouItemNum(
    product.itemNum
    || product.goodsNo
    || product.productNumber
    || product.localProductId
    || product.id
    || product.sourceItemId
    || product.sourceProductId
  );
  const rows = (Array.isArray(product.rows) ? product.rows : []).map((row = {}, index) => {
    const supplyPrice = collectedSupplyPrice(product, row);
    const itemNum = miaoshouItemNum(row.itemNum || row.skuCode || row.skuId || row.id);
    if (!supplyPrice || !itemNum) return null;
    return {
      id: cleanText(row.id) || `sku-${index + 1}`,
      itemNum,
      skuCode: cleanText(row.skuCode),
      collectedPrice: supplyPrice,
      packageWeight: skuPackageWeightGrams(product, row) || "",
      spec1Value: cleanText(row.spec1Value),
      spec2Value: cleanText(row.spec2Value),
    };
  }).filter(Boolean);
  if (!productId || !rows.length) return null;
  return {
    id: productId,
    localProductId: productId,
    itemNum: productItemNum,
    rawTitle: cleanText(product.rawTitle || product.title),
    aiResult: { chineseTitle: cleanText(product.aiResult?.chineseTitle) },
    source: pricingProductSource(product),
    sourceUrl: pricingProductSourceUrl(product),
    rawCollectResult: {
      platform: cleanText(raw.platform || raw.source || product.source),
      sourceItemId: cleanText(raw.sourceItemId || raw.sourceProductId || product.sourceItemId),
      unified: {
        spu: {
          productId: cleanText(raw?.unified?.spu?.productId || raw.sourceItemId || product.sourceItemId),
          productUrl: pricingProductSourceUrl(product),
        },
      },
    },
    rows,
    collectBoxDetailId: cleanText(metadata.collectBoxDetailId),
    updatedAt: cleanText(metadata.updatedAt) || new Date().toISOString(),
  };
}

function mergePricingSupplyCatalog(entries = [], nextEntry = null, limit = 5000) {
  const current = (Array.isArray(entries) ? entries : []).filter((entry) => entry && typeof entry === "object");
  if (!nextEntry || typeof nextEntry !== "object") return current.slice(0, limit);
  const nextId = normalizeIdentifier(nextEntry.id || nextEntry.localProductId || nextEntry.itemNum);
  return [
    nextEntry,
    ...current.filter((entry) => normalizeIdentifier(entry.id || entry.localProductId || entry.itemNum) !== nextId),
  ].slice(0, Math.max(1, Number(limit) || 5000));
}

// 传入的是每件总成本（没有填写其他成本时就是采集价）。
function proposedPrice(supplyPrice, config) {
  const supply = positiveMoney(supplyPrice);
  if (!supply && config.method !== "fixed_declared") return 0;
  if (config.method === "fixed_declared") return positiveMoney(config.value);
  if (config.method === "fixed_markup") return money(supply + config.value);
  return money(supply * (1 + config.value / 100));
}

function rangeSummary(values = []) {
  const prices = values.map(positiveMoney).filter(Boolean);
  if (!prices.length) return { min: 0, max: 0 };
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

function signedRangeSummary(values = []) {
  const prices = values.map((value) => money(value, Number.NaN)).filter(Number.isFinite);
  if (!prices.length) return { min: 0, max: 0 };
  return { min: Math.min(...prices), max: Math.max(...prices) };
}

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

function buildPricingPreview({ items = [], config: rawConfig = {}, products = [], overrides = {}, rounds = {}, mallId = "", storeName = "", pricingMode = "half", automatic = false, onlyOwnProducts = false } = {}) {
  const config = normalizePricingConfig({ ...rawConfig, mallId, pricingMode });
  const automaticRun = automatic === true;
  // 插件核价只管成本表里有的商品：对不上的不列出、不处理，只报个数。
  const ownOnly = onlyOwnProducts === true;
  const grouped = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const orderId = cleanText(item?.priceOrderId);
    if (!orderId || !cleanText(item?.skuId)) continue;
    if (config.spuIds.length && !config.spuIds.includes(cleanText(item.spuId))) continue;
    if (!grouped.has(orderId)) grouped.set(orderId, []);
    grouped.get(orderId).push(item);
  }

  const rows = [];
  let matchedCount = 0;
  let unmatchedCount = 0;
  for (const [priceOrderId, orderItems] of grouped.entries()) {
    const first = orderItems[0] || {};
    const product = findLocalProduct(orderItems, products);
    if (product) matchedCount += 1;
    else unmatchedCount += 1;
    if (!product && (automaticRun || ownOnly)) continue;
    const source = product ? pricingProductSource(product) : "Temu 当前店铺";
    if (config.sourceFilter && source !== config.sourceFilter) continue;
    const officialTimes = Math.max(...orderItems.map((item) => Number(item.times || 0)));
    const storedRound = Number(rounds[pricingRoundKey(config.mallId, config.pricingMode, priceOrderId)] || 0);
    const previousRound = Math.max(0, officialTimes, Number.isFinite(storedRound) ? storedRound : 0);
    const siteId = cleanText(first.siteId);
    const orderCosts = costsForSite(config.costs, siteId);
    const baseSkus = orderItems.map((item) => {
      const localRow = findLocalSkuRow(product, item);
      const skuOverride = positiveMoney(overrides[supplyOverrideKey(config.mallId, config.pricingMode, priceOrderId, item.skuId)]);
      const orderOverride = positiveMoney(overrides[supplyOverrideKey(config.mallId, config.pricingMode, priceOrderId)]);
      const supplyPrice = skuOverride || orderOverride || collectedSupplyPrice(product, localRow);
      const weightGrams = skuPackageWeightGrams(product, localRow);
      const cost = skuCostBreakdown(supplyPrice, weightGrams, orderCosts);
      const minimumAcceptPrice = proposedPrice(cost.totalCost, config);
      const temuReviewPrice = positiveMoney(item.suggestSupplyPrice);
      return {
        skuId: cleanText(item.skuId),
        rawSkuId: item.rawSkuId ?? item.skuId,
        skuCode: cleanText(item.skuCode || localRow?.skuCode),
        skuSpec: cleanText(item.skuSpec || [localRow?.spec1Value, localRow?.spec2Value].filter(Boolean).join(" / ")),
        supplyPrice,
        currentDeclaredPrice: positiveMoney(item.supplierPrice),
        temuReviewPrice,
        minimumAcceptPrice,
        weightGrams,
        ...cost,
        reviewProfit: cost.totalCost && temuReviewPrice ? money(temuReviewPrice - cost.totalCost) : 0,
      };
    });
    const supplyPriceRequired = automaticRun || config.method !== "fixed_declared";
    const missingSupplyCount = supplyPriceRequired ? baseSkus.filter((row) => !row.supplyPrice).length : 0;
    const missingWeightCount = costsNeedWeight(orderCosts) ? baseSkus.filter((row) => !row.weightGrams).length : 0;
    const invalidPrice = baseSkus.some((row) => !row.temuReviewPrice || !row.minimumAcceptPrice);
    const skuActions = baseSkus.map((row) => row.temuReviewPrice >= row.minimumAcceptPrice ? "agree" : "reprice");
    const actionSet = new Set(skuActions);
    let status = "invalid_price";
    let selected = false;
    let round = previousRound;
    let reason = "Temu 核价或本次底线无效";
    if (missingSupplyCount) {
      status = "missing_supply";
      reason = `缺少 ${missingSupplyCount} 个 SKU 的进价，去中控台「商品成本」填`;
    } else if (missingWeightCount) {
      status = "missing_weight";
      reason = `缺少 ${missingWeightCount} 个 SKU 的包装重量，无法按重量算运费`;
    } else if (!invalidPrice && actionSet.size > 1) {
      status = "mixed_review";
      reason = "同一核价单的 SKU 命中了不同动作，已转为异常，需人工处理";
    } else if (!invalidPrice && actionSet.has("agree")) {
      status = "agree";
      selected = true;
      const review = rangeSummary(baseSkus.map((row) => row.temuReviewPrice));
      const floor = rangeSummary(baseSkus.map((row) => row.minimumAcceptPrice));
      reason = `Temu 核价 ¥${review.min.toFixed(2)} ≥ 底线 ¥${floor.max.toFixed(2)}，赚钱，按 Temu 核价同意`;
    } else if (!invalidPrice && previousRound >= config.maxRetries) {
      status = "reject";
      selected = true;
      const reviewProfit = signedRangeSummary(baseSkus.map((row) => row.reviewProfit));
      reason = reviewProfit.min < 0
        ? `按 Temu 核价每件亏 ¥${Math.abs(reviewProfit.min).toFixed(2)}，已达最多 ${config.maxRetries} 次核价，拒绝`
        : `已达最多 ${config.maxRetries} 次核价仍不够利润底线，拒绝核价单`;
    } else if (!invalidPrice) {
      status = "reprice";
      selected = true;
      round = previousRound + 1;
      const review = rangeSummary(baseSkus.map((row) => row.temuReviewPrice));
      const floor = rangeSummary(baseSkus.map((row) => row.minimumAcceptPrice));
      reason = `Temu 核价 ¥${review.max.toFixed(2)} < 底线 ¥${floor.min.toFixed(2)}，第 ${round}/${config.maxRetries} 次重新报价`;
    }
    const skuRows = baseSkus.map((row, index) => {
      const proposedDeclaredPrice = status === "agree"
        ? row.temuReviewPrice
        : status === "reprice"
          ? row.minimumAcceptPrice
          : config.method === "fixed_declared"
            ? row.minimumAcceptPrice
            : 0;
      const profit = row.totalCost && proposedDeclaredPrice ? money(proposedDeclaredPrice - row.totalCost) : 0;
      const profitRate = row.totalCost ? money((profit / row.totalCost) * 100) : 0;
      return {
        ...row,
        action: skuActions[index],
        proposedDeclaredPrice,
        profit,
        profitRate,
      };
    });
    const proposedRange = rangeSummary(skuRows.map((row) => row.proposedDeclaredPrice));
    const supplyRange = rangeSummary(skuRows.map((row) => row.supplyPrice));
    const currentRange = rangeSummary(skuRows.map((row) => row.currentDeclaredPrice));
    const reviewRange = rangeSummary(skuRows.map((row) => row.temuReviewPrice));
    const profitRange = signedRangeSummary(skuRows.map((row) => row.profit));
    const costRange = rangeSummary(skuRows.map((row) => row.totalCost));
    const reviewProfitRange = signedRangeSummary(skuRows.map((row) => row.reviewProfit));
    const profitRateRange = signedRangeSummary(skuRows.map((row) => row.profitRate));
    rows.push({
      id: priceOrderId,
      priceOrderId,
      ...(siteId ? { siteId, siteName: cleanText(first.siteName).slice(0, 20) } : {}),
      rawPriceOrderId: first.rawPriceOrderId ?? priceOrderId,
      spuId: cleanText(first.spuId),
      productName: cleanText(first.productName) || cleanText(product?.rawTitle) || `SPU ${cleanText(first.spuId)}`,
      imageUrl: cleanText(first.imageUrl || product?.mainImage),
      source,
      sourceUrl: product ? pricingProductSourceUrl(product) : "",
      localProductId: cleanText(product?.id || product?.localProductId),
      skuCount: skuRows.length,
      skus: skuRows,
      supplyRange,
      currentRange,
      reviewRange,
      proposedRange,
      profitRange,
      profitRateRange,
      costRange,
      reviewProfitRange,
      missingSupplyCount,
      missingWeightCount,
      status,
      selected,
      previousRound,
      round,
      maxRetries: config.maxRetries,
      officialTimes,
      reason,
    });
  }

  const stableRows = rows.map((row) => ({
    id: row.id,
    spuId: row.spuId,
    status: row.status,
    round: row.round,
    skus: row.skus.map((sku) => ({ skuId: sku.skuId, supplyPrice: sku.supplyPrice, totalCost: sku.totalCost, proposedDeclaredPrice: sku.proposedDeclaredPrice })),
  }));
  return {
    id: randomUUID(),
    policyVersion: PRICING_PREVIEW_POLICY_VERSION,
    mallId: config.mallId,
    storeName: cleanText(storeName).slice(0, 80),
    pricingMode: config.pricingMode,
    automatic: automaticRun,
    onlyOwnProducts: ownOnly,
    config,
    rows,
    sourceTotal: grouped.size,
    matchedCount,
    unmatchedCount,
    total: rows.length,
    readyCount: rows.filter((row) => ACTIONABLE_STATUSES.has(row.status)).length,
    skippedCount: rows.filter((row) => !ACTIONABLE_STATUSES.has(row.status)).length,
    actionCounts: {
      agree: rows.filter((row) => row.status === "agree").length,
      reprice: rows.filter((row) => row.status === "reprice").length,
      reject: rows.filter((row) => row.status === "reject").length,
      exception: rows.filter((row) => !["agree", "reprice", "reject"].includes(row.status)).length,
    },
    fingerprint: fingerprint({ mallId: config.mallId, pricingMode: config.pricingMode, automatic: automaticRun, config, rows: stableRows }),
    createdAt: new Date().toISOString(),
  };
}

function submissionDecisions(preview, selectedIds = []) {
  const selected = new Set((Array.isArray(selectedIds) && selectedIds.length ? selectedIds : preview?.rows?.filter((row) => row.selected).map((row) => row.id) || []).map(cleanText));
  return (Array.isArray(preview?.rows) ? preview.rows : [])
    .filter((row) => ACTIONABLE_STATUSES.has(row.status) && Number(row.missingSupplyCount || 0) === 0 && selected.has(cleanText(row.id)))
    .map((row) => ({
      id: row.id,
      priceOrderId: row.priceOrderId,
      rawPriceOrderId: row.rawPriceOrderId,
      spuId: row.spuId,
      productName: row.productName,
      officialTimes: Number(row.officialTimes || 0),
      action: row.status,
      round: Number(row.round || 0),
      skuPrices: row.skus.map((sku) => ({
        skuId: sku.skuId,
        rawSkuId: sku.rawSkuId ?? sku.skuId,
        price: positiveMoney(sku.proposedDeclaredPrice),
      })).filter((sku) => sku.skuId && (row.status === "reject" || sku.price > 0)),
    }))
    .filter((row) => row.skuPrices.length > 0);
}

function buildSubmissionBatches(decisions = [], pricingMode = "half", batchSize = 200) {
  const size = Math.max(1, Math.min(200, Number(batchSize) || 200));
  const batches = [];
  const orderPayload = (decision, supplierResult) => ({
      priceOrderId: decision.rawPriceOrderId ?? decision.priceOrderId,
      supplierResult,
      bargainReasonList: [],
      items: decision.skuPrices.map((sku) => ({ productSkuId: sku.rawSkuId ?? sku.skuId, price: Math.round(sku.price * 100) })),
  });
  for (const action of ["agree", "reprice", "reject"]) {
    const matching = decisions.filter((decision) => decision.action === action);
    for (let index = 0; index < matching.length; index += size) {
      const group = matching.slice(index, index + size);
      let payload;
      if (action === "reject") {
        payload = pricingMode === "half"
          ? {
              itemRequests: group.map((decision) => ({
                priceOrderId: decision.rawPriceOrderId ?? decision.priceOrderId,
                supplierResult: 3,
                items: decision.skuPrices.map((sku) => ({ productSkuId: sku.rawSkuId ?? sku.skuId })),
              })),
            }
          : { items: [], rejectOrderIdList: group.map((decision) => decision.rawPriceOrderId ?? decision.priceOrderId) };
      } else {
        const supplierResult = pricingMode === "half" ? 2 : action === "agree" ? 1 : 2;
        payload = pricingMode === "half"
          ? { itemRequests: group.map((decision) => orderPayload(decision, supplierResult)) }
          : { items: group.map((decision) => orderPayload(decision, supplierResult)), rejectOrderIdList: [] };
      }
      batches.push({ action, decisions: group, payload });
    }
  }
  return batches;
}

// 每次提交后把每个核价单的结果存一条，给“核价数据”页面用。
function buildPricingRecords({ preview = null, decisions = [], appliedIds = [], pendingIds = [], unknownIds = [], submittedAt = "" } = {}) {
  const rowsById = new Map((Array.isArray(preview?.rows) ? preview.rows : []).map((row) => [cleanText(row.id), row]));
  const applied = new Set((appliedIds || []).map(cleanText));
  const unconfirmed = new Set([...(pendingIds || []), ...(unknownIds || [])].map(cleanText));
  const at = cleanText(submittedAt) || new Date().toISOString();
  return (Array.isArray(decisions) ? decisions : []).map((decision) => {
    const id = cleanText(decision.id);
    const row = rowsById.get(id) || {};
    const declared = rangeSummary((decision.skuPrices || []).map((sku) => sku.price));
    return {
      id: `${at}:${id}`,
      at,
      mallId: cleanText(preview?.mallId),
      storeName: cleanText(preview?.storeName).slice(0, 80),
      pricingMode: preview?.pricingMode === "full" ? "full" : "half",
      priceOrderId: cleanText(decision.priceOrderId),
      spuId: cleanText(decision.spuId),
      // 对上的商品：看板按它算类目、出图风格的通过率，被拒的商品也靠它“换图重做”。
      localProductId: cleanText(row.localProductId).slice(0, 200),
      productName: cleanText(decision.productName || row.productName).slice(0, 120),
      imageUrl: cleanText(row.imageUrl).slice(0, 500),
      action: ["agree", "reprice", "reject"].includes(decision.action) ? decision.action : "reject",
      round: Number(decision.round || 0),
      outcome: applied.has(id) ? "applied" : unconfirmed.has(id) ? "unconfirmed" : "failed",
      skuCount: Number(row.skuCount || (decision.skuPrices || []).length || 0),
      cost: money(row.costRange?.min, 0),
      reviewPrice: money(row.reviewRange?.min, 0),
      declaredPrice: decision.action === "reject" ? 0 : declared.min,
      profit: decision.action === "reject" ? 0 : money(row.profitRange?.min, 0),
      reviewProfit: money(row.reviewProfitRange?.min, 0),
    };
  });
}

function mergePricingRecords(current = [], next = [], limit = PRICING_RECORD_LIMIT) {
  const max = Math.max(1, Number(limit) || PRICING_RECORD_LIMIT);
  const merged = [...(Array.isArray(next) ? next : []), ...(Array.isArray(current) ? current : [])]
    .filter((record) => record && typeof record === "object");
  if (merged.length <= max) return merged;
  // 超了先从最旧的往前丢重报记录，还超再按新旧截。
  let extra = merged.length - max;
  const drop = new Set();
  for (let index = merged.length - 1; index >= 0 && extra > 0; index -= 1) {
    if (merged[index].action !== "reprice") continue;
    drop.add(index);
    extra -= 1;
  }
  return merged.filter((_, index) => !drop.has(index)).slice(0, max);
}

// 按北京时间每天、每个店铺累加的核价数，给“核价数据”和自动运营总览算总数用。
// 结构：{ version: 1, days: { "2026-12-14": { "<mallId>": { storeName, processed, agree, reprice, reject, profit, lossBlocked, lossAvoided, unconfirmed, failed } } } }
// processed / agree / reprice / reject / profit / lossBlocked / lossAvoided 只算 Temu 已确认执行的，和原来从明细里数的口径一样。
const STAT_FIELDS = ["processed", "agree", "reprice", "reject", "profit", "lossBlocked", "lossAvoided", "unconfirmed", "failed"];

function emptyStatEntry(storeName = "") {
  return { storeName: cleanText(storeName).slice(0, 80), processed: 0, agree: 0, reprice: 0, reject: 0, profit: 0, lossBlocked: 0, lossAvoided: 0, unconfirmed: 0, failed: 0 };
}

function normalizePricingRecordStats(input) {
  if (!input || typeof input !== "object" || !input.days || typeof input.days !== "object") return null;
  const days = {};
  for (const [day, malls] of Object.entries(input.days)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !malls || typeof malls !== "object") continue;
    for (const [mallId, entry] of Object.entries(malls)) {
      if (!entry || typeof entry !== "object") continue;
      const clean = emptyStatEntry(entry.storeName);
      for (const field of STAT_FIELDS) clean[field] = field === "profit" || field === "lossAvoided" ? money(entry[field], 0) : Math.max(0, Math.trunc(Number(entry[field]) || 0));
      (days[day] ||= {})[cleanText(mallId)] = clean;
    }
  }
  return { version: 1, days };
}

function addPricingRecordStats(stats, records = [], { nowMs = Date.now() } = {}) {
  const output = normalizePricingRecordStats(stats) || { version: 1, days: {} };
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record !== "object") continue;
    const day = localDay(record.at);
    if (!day) continue;
    const mallId = cleanText(record.mallId);
    const malls = (output.days[day] ||= {});
    const entry = (malls[mallId] ||= emptyStatEntry(record.storeName));
    if (!entry.storeName && record.storeName) entry.storeName = cleanText(record.storeName).slice(0, 80);
    if (record.outcome === "unconfirmed") { entry.unconfirmed += 1; continue; }
    if (record.outcome === "failed") { entry.failed += 1; continue; }
    if (record.outcome !== "applied") continue;
    const action = ["agree", "reprice", "reject"].includes(record.action) ? record.action : "reject";
    entry.processed += 1;
    entry[action] += 1;
    if (action === "agree") entry.profit = money(entry.profit + money(record.profit, 0));
    if (action === "reject" && Number(record.reviewProfit) < 0) {
      entry.lossBlocked += 1;
      entry.lossAvoided = money(entry.lossAvoided - Number(record.reviewProfit));
    }
  }
  const oldest = localDay(new Date(nowMs - PRICING_STATS_DAYS * DAY_MS).toISOString());
  for (const day of Object.keys(output.days)) if (oldest && day < oldest) delete output.days[day];
  return output;
}

// 老账号还没有 recordStats 时，从现有明细算一份（只用于读，第一次提交时才存）。
function pricingRecordStats(pricing = {}) {
  return normalizePricingRecordStats(pricing?.recordStats) || addPricingRecordStats(null, pricing?.records);
}

// 一段时间、某个店铺的累加数：{ totals, byStore, daily }。
function pricingStatsInRange(stats, { from = "", to = "", mallId = "" } = {}) {
  const totals = emptyStatEntry();
  const stores = new Map();
  const daily = new Map();
  for (const [day, malls] of Object.entries(normalizePricingRecordStats(stats)?.days || {})) {
    if (from && (day < from || day > to)) continue;
    for (const [id, entry] of Object.entries(malls)) {
      if (mallId && id !== mallId) continue;
      for (const field of STAT_FIELDS) totals[field] += entry[field];
      const store = stores.get(id) || { ...emptyStatEntry(entry.storeName), mallId: id };
      for (const field of STAT_FIELDS) store[field] += entry[field];
      if (entry.storeName) store.storeName = entry.storeName;
      stores.set(id, store);
      const dayEntry = daily.get(day) || { day, agree: 0, reprice: 0, reject: 0 };
      dayEntry.agree += entry.agree;
      dayEntry.reprice += entry.reprice;
      dayEntry.reject += entry.reject;
      daily.set(day, dayEntry);
    }
  }
  totals.profit = money(totals.profit);
  totals.lossAvoided = money(totals.lossAvoided);
  return { totals, stores: [...stores.values()], daily };
}

function localDay(iso = "") {
  const date = new Date(Date.parse(iso) + 8 * 60 * 60 * 1000);
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
}

// 汇总给数据页面：只算 Temu 已确认执行的记录。
// 时间按北京时间的自然日算：today 今天、yesterday 昨天、7/30/90 含今天往前几天、0 全部。
const PRICING_RANGES = new Set(["today", "yesterday", "7", "30", "90", "0"]);
const DAY_MS = 24 * 60 * 60 * 1000;

function pricingRangeDays(range, nowMs) {
  const today = localDay(new Date(nowMs).toISOString());
  if (range === "today") return { from: today, to: today };
  if (range === "yesterday") {
    const yesterday = localDay(new Date(nowMs - DAY_MS).toISOString());
    return { from: yesterday, to: yesterday };
  }
  const span = Number(range);
  if (!span) return { from: "", to: "" };
  return { from: localDay(new Date(nowMs - (span - 1) * DAY_MS).toISOString()), to: today };
}

function summarizePricingRecords(records = [], { days = 30, range = "", mallId = "", nowMs = Date.now(), waitingOrderIds = [], stats = null } = {}) {
  const rangeKey = PRICING_RANGES.has(String(range)) ? String(range)
    : [7, 30, 90].includes(Number(days)) ? String(Number(days)) : "0";
  const { from, to } = pricingRangeDays(rangeKey, nowMs);
  const all = (Array.isArray(records) ? records : []).filter((record) => record && typeof record === "object");
  const stores = [...new Map(all.filter((record) => record.mallId).map((record) => [record.mallId, {
    mallId: record.mallId,
    storeName: record.storeName || `店铺 ${record.mallId.slice(-4)}`,
  }])).values()];
  const scoped = all.filter((record) => {
    if (mallId && record.mallId !== mallId) return false;
    if (!from) return true;
    const day = localDay(record.at);
    return Boolean(day) && day >= from && day <= to;
  });
  const confirmed = scoped.filter((record) => record.outcome === "applied");
  const avg = (values) => values.length ? money(values.reduce((sum, value) => sum + value, 0) / values.length) : 0;
  const tally = (list) => {
    const agreed = list.filter((record) => record.action === "agree");
    const lossBlocked = list.filter((record) => record.action === "reject" && record.reviewProfit < 0);
    return {
      processed: list.length,
      agree: agreed.length,
      reprice: list.filter((record) => record.action === "reprice").length,
      reject: list.filter((record) => record.action === "reject").length,
      passRate: list.length ? money((agreed.length / list.length) * 100) : 0,
      avgProfit: avg(agreed.map((record) => record.profit)),
      totalProfit: money(agreed.reduce((sum, record) => sum + record.profit, 0)),
      lossBlocked: lossBlocked.length,
      lossAvoided: money(lossBlocked.reduce((sum, record) => sum - record.reviewProfit, 0)),
    };
  };
  const daily = new Map();
  // 7 天、30 天把没核价的日子也列出来，图上能看出哪天没做。
  if (from && from !== to && ["7", "30"].includes(rangeKey)) {
    for (let time = Date.parse(`${from}T00:00:00+08:00`); localDay(new Date(time).toISOString()) <= to; time += DAY_MS) {
      const day = localDay(new Date(time).toISOString());
      daily.set(day, { day, agree: 0, reprice: 0, reject: 0 });
    }
  }
  for (const record of confirmed) {
    const day = localDay(record.at);
    if (!day) continue;
    const entry = daily.get(day) || { day, agree: 0, reprice: 0, reject: 0 };
    entry[record.action] += 1;
    daily.set(day, entry);
  }
  let byStore = [...new Map(confirmed.map((record) => [record.mallId, record.storeName])).entries()]
    .map(([id, storeName]) => ({
      mallId: id,
      storeName: storeName || `店铺 ${String(id).slice(-4)}`,
      ...tally(confirmed.filter((record) => record.mallId === id)),
    }))
    .sort((left, right) => right.processed - left.processed);
  let totals = {
    ...tally(confirmed),
    unconfirmed: scoped.filter((record) => record.outcome === "unconfirmed").length,
    failed: scoped.filter((record) => record.outcome === "failed").length,
  };
  // 有累加数时总数、店铺、每天都用它（明细只留最近一部分，数出来会少）。
  if (stats) {
    const summed = pricingStatsInRange(stats, { from, to, mallId: cleanText(mallId) });
    const fromStat = (entry) => ({
      processed: entry.processed,
      agree: entry.agree,
      reprice: entry.reprice,
      reject: entry.reject,
      passRate: entry.processed ? money((entry.agree / entry.processed) * 100) : 0,
      avgProfit: entry.agree ? money(entry.profit / entry.agree) : 0,
      totalProfit: money(entry.profit),
      lossBlocked: entry.lossBlocked,
      lossAvoided: money(entry.lossAvoided),
    });
    totals = { ...fromStat(summed.totals), unconfirmed: summed.totals.unconfirmed, failed: summed.totals.failed };
    byStore = summed.stores
      .filter((entry) => entry.processed > 0)
      .map((entry) => ({ mallId: entry.mallId, storeName: entry.storeName || `店铺 ${String(entry.mallId).slice(-4)}`, ...fromStat(entry) }))
      .sort((left, right) => right.processed - left.processed);
    // 每天的数也换成累加数：先清掉从明细数出来的，再填累加数（7 天、30 天预先放好的空日子留着）。
    const keepEmptyDays = from && from !== to && ["7", "30"].includes(rangeKey);
    for (const day of [...daily.keys()]) {
      if (keepEmptyDays) daily.set(day, { day, agree: 0, reprice: 0, reject: 0 });
      else daily.delete(day);
    }
    for (const [day, entry] of summed.daily) if (entry.agree || entry.reprice || entry.reject) daily.set(day, entry);
  }
  return {
    days: Number(rangeKey === "today" || rangeKey === "yesterday" ? 1 : rangeKey),
    range: rangeKey,
    from,
    to,
    mallId: cleanText(mallId),
    stores,
    totals: {
      ...totals,
      waiting: (Array.isArray(waitingOrderIds) ? waitingOrderIds : []).length,
    },
    byStore,
    daily: [...daily.values()].sort((left, right) => left.day.localeCompare(right.day)),
    records: scoped.slice(0, 300),
  };
}

// 重报过、之后再也没在 Temu 待核价列表里出现的单子，算“等平台回价”。
function pricingWaitingOrderIds(records = [], lastReadAt = "", lastReadOrderIds = [], mallId = "") {
  const latest = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record?.priceOrderId || record.outcome !== "applied") continue;
    if (mallId && record.mallId !== mallId) continue;
    const key = `${record.mallId}:${record.priceOrderId}`;
    if (!latest.has(key)) latest.set(key, record);
  }
  const readMs = Date.parse(lastReadAt || "");
  const seen = new Set((lastReadOrderIds || []).map(cleanText));
  return [...latest.values()]
    .filter((record) => record.action === "reprice")
    .filter((record) => !(Number.isFinite(readMs) && readMs > Date.parse(record.at) && seen.has(record.priceOrderId)))
    .map((record) => record.priceOrderId);
}

function pricingJobTimeoutError(job = {}, nowMs = Date.now()) {
  const updatedAt = Date.parse(job.updatedAt || job.createdAt || "");
  if (!Number.isFinite(updatedAt)) return "";
  if (job.status === "queued" && updatedAt < nowMs - 30 * 1000) {
    return "核价任务没有执行，请刷新 Temu 页面后再试";
  }
  if (job.status === "running" && updatedAt < nowMs - 3 * 60 * 1000) {
    return "插件读取 Temu 超时，请确认 Temu 页面已登录后重新读取";
  }
  return "";
}

const api = {
  collectedSupplyPrice,
  costFormulaText,
  costsNeedWeight,
  costsForSite,
  findLocalProduct,
  findLocalProductByScan,
  findLocalSkuRow,
  skuCostBreakdown,
  normalizeCostItems,
  PRICING_PREVIEW_POLICY_VERSION,
  PRICING_RECORD_LIMIT,
  addPricingRecordStats,
  normalizePricingRecordStats,
  pricingRecordStats,
  pricingStatsInRange,
  buildPricingPreview,
  buildPricingRecords,
  buildPricingSupplyCatalogEntry,
  buildSubmissionBatches,
  cleanText,
  mergePricingRecords,
  mergePricingSupplyCatalog,
  miaoshouItemNum,
  normalizePricingCosts,
  normalizePricingConfig,
  pricingAutomaticRunDue,
  pricingConfigKey,
  pricingConfigForDetectedStore,
  pricingJobTimeoutError,
  pricingRoundKey,
  pricingWaitingOrderIds,
  proposedPrice,
  rememberConfirmedPricingRounds,
  skuPackageWeightGrams,
  submissionDecisions,
  summarizePricingRecords,
  supplyOverrideKey,
};

if (typeof module !== "undefined" && module.exports) module.exports = api;
else globalThis.OpsPricing = api;
})();
