(function () {
// Temu 自动报活动：插件在 Temu 页面读到可报名的活动和商品，交给这里按客户的成本和利润要求算报名价，
// 客户在插件小窗里看过、点确认后，插件再去 Temu 报名。
// 保底价按进价 + 成本项 + 每件至少赚自动算；成本表里没有的商品不报。
const { createHash } = typeof module !== "undefined" && module.exports ? require("./shim.js") : globalThis.OpsShim;

const ACTIVITY_PREVIEW_POLICY_VERSION = "activity-cost-floor-v1";
const ACTIVITY_RECORD_LIMIT = 2000;
const ACTIVITY_SUBMIT_BATCH = 100;
// 折扣类活动（报的是几折，不是价格）。
const DISCOUNT_ACTIVITY_TYPES = new Set([51, 52, 53]);
// 报过、结果待确认的同一活动同一商品，这段时间内不再拿出来，防止重复报名；活动有结束时间的按结束时间。
const ENROLLED_HOLD_MS = 7 * 24 * 60 * 60 * 1000;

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

// 保底价可以按利润（成本 + 每件至少赚）或按折扣（日常价最多打几折）二选一；按折扣时低于成本的也不报。
function normalizeActivityMaxDiscount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 8;
  return Math.max(1, Math.min(9.9, Math.round(number * 10) / 10));
}

function normalizeActivityRule(input = {}) {
  const source = input && typeof input === "object" ? input : {};
  const mode = source.mode === "discount" ? "discount" : "profit";
  return {
    configured: source.configured === true,
    mode,
    minProfit: Math.max(0, Math.min(10000, money(source.minProfit, 0))),
    ...(mode === "discount" ? { maxDiscount: normalizeActivityMaxDiscount(source.maxDiscount) } : {}),
    // Temu 建议的活动价不够保底价时：true = 按保底价报（不超过 Temu 允许的最高价），false = 这件不报。
    raiseToFloor: source.raiseToFloor !== false,
    // 上架不满这么多天的新品先不报；0 是新老一起报。
    newDays: Math.max(0, Math.min(60, Math.trunc(Number(source.newDays)) || 0)),
  };
}

function activityRuleText(rule = {}) {
  return rule.mode === "discount"
    ? `报名价最多打 ${normalizeActivityMaxDiscount(rule.maxDiscount)} 折（低于成本的不报）`
    : `报名价每件至少赚 ${money(rule.minProfit).toFixed(2)}`;
}

function rangeOf(values = []) {
  const list = values.map((value) => money(value, Number.NaN)).filter(Number.isFinite);
  if (!list.length) return { min: 0, max: 0 };
  return { min: Math.min(...list), max: Math.max(...list) };
}

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 32);
}

function activityEndMs(activity = {}) {
  const value = activity.endTime;
  const number = Number(value);
  if (Number.isFinite(number) && number > 0) return number < 1e12 ? number * 1000 : number;
  const parsed = Date.parse(cleanText(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function enrolledKey(mallId, activityKey, productId) {
  return `${cleanText(mallId)}:${cleanText(activityKey)}:${cleanText(productId)}`;
}

// 已经报上（或报了还没确认）的活动商品：活动没结束前不再报。
function heldEnrollments(records = [], nowMs = Date.now()) {
  const held = new Set();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || !["success", "unverified"].includes(record.outcome)) continue;
    const endMs = Number(record.endMs || 0);
    const atMs = Date.parse(record.at || "");
    const until = endMs > 0 ? endMs : (Number.isFinite(atMs) ? atMs + ENROLLED_HOLD_MS : 0);
    if (until > nowMs) held.add(enrolledKey(record.mallId, record.activityKey, record.productId));
  }
  return held;
}

// 一个 SKU 的报名价。floorPrice = 每件成本 + 至少赚；Temu 给的建议价够就用建议价，不够按规则抬到保底价或不报。
function calculateActivityPrice(input = {}) {
  const dailyPrice = positiveMoney(input.dailyPrice);
  const suggestedPrice = positiveMoney(input.suggestedPrice);
  const referencePrice = positiveMoney(input.referencePrice) || null;
  const suggestedDiscount = Math.max(0, Number(input.suggestedDiscount) || 0);
  const cost = positiveMoney(input.cost);
  // 按折扣：保底价 = 日常价 × 最多打几折，不再用 floorPrice。
  const floorDiscount = Number(input.floorDiscount) > 0 ? normalizeActivityMaxDiscount(input.floorDiscount) : 0;
  const floorPrice = floorDiscount ? money(dailyPrice * floorDiscount / 10) : positiveMoney(input.floorPrice);
  const discountActivity = DISCOUNT_ACTIVITY_TYPES.has(Number(input.activityType));
  const raiseToFloor = input.raiseToFloor !== false;
  const blocked = (reason, extra = {}) => ({ safe: false, reason, dailyPrice, suggestedPrice, floorPrice, cost, ...extra });
  if (!dailyPrice) return blocked("Temu 没给日常价");
  if (!floorPrice) return blocked("缺成本，算不出保底价");
  if (floorDiscount && floorPrice < cost) {
    return blocked(`打 ${floorDiscount} 折 ¥${floorPrice.toFixed(2)} 低于成本 ¥${cost.toFixed(2)}，没报`);
  }
  if (floorPrice > dailyPrice) return blocked(`保底价 ¥${floorPrice.toFixed(2)} 比日常价 ¥${dailyPrice.toFixed(2)} 还高`);
  let candidate = suggestedPrice;
  if (!candidate && suggestedDiscount > 0) candidate = money(dailyPrice * suggestedDiscount / 10);
  if (!candidate) return blocked("Temu 没给建议活动价");
  if (referencePrice !== null && floorPrice > referencePrice) {
    return blocked(`Temu 最高只收 ¥${referencePrice.toFixed(2)}，低于保底价 ¥${floorPrice.toFixed(2)}`);
  }
  if (candidate < floorPrice && !raiseToFloor) {
    return blocked(floorDiscount
      ? `建议活动价 ¥${candidate.toFixed(2)} 比 ${floorDiscount} 折 ¥${floorPrice.toFixed(2)} 还低，没报`
      : `建议活动价 ¥${candidate.toFixed(2)} 每件只赚 ¥${money(candidate - cost).toFixed(2)}，不够`);
  }
  let finalPrice = money(Math.max(candidate, floorPrice));
  let activityDiscount = null;
  if (discountActivity) {
    // 折扣类活动报的是几折（0.1 折一档），往上取整保证不低于保底价。
    // 减一点点再往上取整：8 折算出来的 0.8000000001 不能被取成 8.1 折。
    activityDiscount = Math.min(10, Math.max(5, Math.ceil(finalPrice / dailyPrice * 100 - 1e-6) / 10));
    finalPrice = money(dailyPrice * activityDiscount / 10);
    if (finalPrice < floorPrice) {
      activityDiscount = Math.min(10, money(activityDiscount + 0.1));
      finalPrice = money(dailyPrice * activityDiscount / 10);
    }
    if (activityDiscount > 9.9) return blocked("折扣活动最高只能报 9.9 折，按保底价报不了");
    if (suggestedDiscount > 0 && activityDiscount > suggestedDiscount + 1e-9) {
      return blocked(`Temu 要求至少打到 ${suggestedDiscount} 折，按保底价只能打 ${activityDiscount} 折`);
    }
  }
  if (referencePrice !== null && finalPrice > referencePrice) {
    return blocked(`报名价 ¥${finalPrice.toFixed(2)} 高于 Temu 最高可报 ¥${referencePrice.toFixed(2)}`);
  }
  if (finalPrice < floorPrice) return blocked("算出的报名价低于保底价");
  return {
    safe: true,
    reason: finalPrice > candidate ? (floorDiscount ? `建议价低于 ${floorDiscount} 折，按 ${floorDiscount} 折报` : "建议价不够，按保底价报") : "按 Temu 建议价报",
    raised: finalPrice > candidate,
    dailyPrice,
    suggestedPrice: candidate,
    floorPrice,
    cost,
    finalPrice,
    profit: money(finalPrice - cost),
    activityPrice: Math.round(finalPrice * 100),
    activityDiscount,
    discountActivity,
  };
}

function isTieredActivity(item) {
  if (!item) return false;
  return /阶梯|ladder|tiered/i.test([item.activityName, item.activityThematicName].filter(Boolean).join(" "))
    || item.tiered === true || item.tieredActivity === true || item.isLadder === true
    || ["tieredActivityPrice", "tieredActivityPriceList", "ladderPriceList"].some((key) => item[key] != null);
}

// helpers 由调用方传入（复用核价那套找商品、算成本的函数），这里不重复实现。
function buildActivityPreview({
  activities = [],
  products = [],
  costs = {},
  rule: rawRule = {},
  mallId = "",
  storeName = "",
  pricingMode = "half",
  records = [],
  helpers,
  holdReason = () => "",
  nowMs = Date.now(),
} = {}) {
  const rule = normalizeActivityRule(rawRule);
  const { findLocalProduct, findLocalSkuRow, collectedSupplyPrice, skuPackageWeightGrams, skuCostBreakdown, costsNeedWeight } = helpers;
  const held = heldEnrollments(records, nowMs);
  const rows = [];
  const plans = [];
  let notOwnCount = 0;
  let enrolledCount = 0;
  let heldBackCount = 0;
  const notOwnIds = new Set();
  for (const activity of Array.isArray(activities) ? activities : []) {
    const activityKey = cleanText(activity?.activityKey);
    const activityType = Number(activity?.activityType);
    if (!activityKey || !Number.isFinite(activityType)) continue;
    const discountActivity = DISCOUNT_ACTIVITY_TYPES.has(activityType);
    const tieredActivity = isTieredActivity(activity);
    const plan = {
      activityKey,
      activityType,
      activityThematicId: activity.activityThematicId == null || activity.activityThematicId === "" ? null : Number(activity.activityThematicId),
      activityName: cleanText(activity.activityName).slice(0, 120) || "未命名活动",
      startTime: activity.startTime ?? null,
      endTime: activity.endTime ?? null,
      endMs: activityEndMs(activity),
      products: [],
    };
    for (const product of Array.isArray(activity.products) ? activity.products : []) {
      const productId = cleanText(product?.productId);
      if (!productId) continue;
      if (held.has(enrolledKey(mallId, activityKey, productId))) {
        enrolledCount += 1;
        continue;
      }
      const sites = Array.isArray(product.sites) ? product.sites : [];
      const extCodes = sites.flatMap((site) => (site.skcs || []).flatMap((skc) => [skc.extCode, ...(skc.skus || []).map((sku) => sku.extCode)]))
        .map(cleanText).filter(Boolean);
      const local = findLocalProduct([
        { spuId: productId, productName: product.productName },
        ...extCodes.slice(0, 20).map((skuCode) => ({ skuCode })),
      ], products);
      if (!local) {
        notOwnCount += 1;
        notOwnIds.add(productId);
        continue;
      }
      const wait = holdReason(productId, product.productName);
      if (wait) {
        heldBackCount += 1;
        const none = { min: 0, max: 0 };
        rows.push({
          id: `${activityKey}:${productId}`, activityKey, activityName: plan.activityName, productId, localProductId: cleanText(local.localProductId || local.id),
          productName: cleanText(product.productName || local.title || local.rawTitle).slice(0, 120), imageUrl: cleanText(product.imageUrl).slice(0, 500),
          skuCount: 0, status: "blocked", raised: false, reason: wait, cost: none, daily: none, suggested: none, price: none, profit: none,
        });
        continue;
      }
      const calculations = [];
      const builtSites = [];
      for (const site of sites) {
        // 各站点头程运费不同，按这个站点的头程算成本。
        const siteCosts = typeof helpers.costsForSite === "function" ? helpers.costsForSite(costs, site.siteId) : costs;
        const builtSkcs = [];
        for (const skc of Array.isArray(site.skcs) ? site.skcs : []) {
          const skcCalcs = [];
          const builtSkus = [];
          for (const sku of Array.isArray(skc.skus) ? skc.skus : []) {
            let calc;
            if (tieredActivity || isTieredActivity(product) || isTieredActivity(sku)) {
              calc = { safe: false, reason: "阶梯价活动要逐档报价，请到 Temu 手动报" };
            } else {
              const localRow = findLocalSkuRow(local, { skuId: sku.skuId, skuCode: sku.extCode || skc.extCode });
              const supply = collectedSupplyPrice(local, localRow);
              const weight = skuPackageWeightGrams(local, localRow);
              if (!supply) {
                calc = { safe: false, reason: "缺进价，去中控台「商品成本」填" };
              } else if (costsNeedWeight(siteCosts) && !weight) {
                calc = { safe: false, reason: "缺包装重量，算不出运费" };
              } else {
                const cost = skuCostBreakdown(supply, weight, siteCosts).totalCost;
                calc = calculateActivityPrice({
                  dailyPrice: sku.dailyPrice ?? skc.dailyPrice,
                  suggestedPrice: sku.suggestPrice,
                  referencePrice: sku.referencePrice ?? skc.referencePrice,
                  suggestedDiscount: sku.suggestDiscount ?? skc.suggestDiscount,
                  activityType,
                  floorPrice: money(cost + rule.minProfit),
                  ...(rule.mode === "discount" ? { floorDiscount: rule.maxDiscount } : {}),
                  cost,
                  raiseToFloor: rule.raiseToFloor,
                });
              }
            }
            calculations.push(calc);
            skcCalcs.push(calc);
            const builtSku = { skuId: sku.rawSkuId ?? sku.skuId };
            if (calc.safe) {
              if (discountActivity) builtSku.activityDiscount = Math.round(calc.activityDiscount * 10);
              else builtSku.activityPrice = calc.activityPrice;
            }
            builtSkus.push(builtSku);
          }
          const builtSkc = { skcId: skc.rawSkcId ?? skc.skcId, skuList: builtSkus };
          // 服装同一颜色的尺码只能报一个价：取最高的那个（最赚钱），再核对每个尺码都不超过 Temu 允许的最高价。
          if (product.isApparel && skcCalcs.length && skcCalcs.every((calc) => calc.safe)) {
            const top = skcCalcs.reduce((best, calc) => (calc.finalPrice > best.finalPrice ? calc : best), skcCalcs[0]);
            const unified = skcCalcs.map((calc) => {
              const finalPrice = discountActivity ? money(calc.dailyPrice * top.activityDiscount / 10) : top.finalPrice;
              return { calc, finalPrice };
            });
            const broken = skcCalcs.find((calc, index) => {
              const sku = (skc.skus || [])[index] || {};
              const reference = positiveMoney(sku.referencePrice ?? skc.referencePrice);
              return (reference && unified[index].finalPrice > reference) || unified[index].finalPrice < calc.floorPrice;
            });
            if (broken) {
              for (const calc of skcCalcs) Object.assign(calc, { safe: false, reason: "同一颜色的尺码报不成同一个价，请到 Temu 手动报" });
            } else {
              for (const item of unified) Object.assign(item.calc, { finalPrice: item.finalPrice, profit: money(item.finalPrice - item.calc.cost) });
              if (discountActivity) builtSkc.activityDiscount = Math.round(top.activityDiscount * 10);
              else builtSkc.activityPrice = top.activityPrice;
              builtSkc.skuList = builtSkus.map((sku) => ({ skuId: sku.skuId }));
            }
          }
          builtSkcs.push(builtSkc);
        }
        builtSites.push({ siteId: site.siteId ?? null, skcList: builtSkcs });
      }
      const safe = calculations.length > 0 && calculations.every((calc) => calc.safe);
      const unsafe = calculations.find((calc) => !calc.safe);
      const row = {
        id: `${activityKey}:${productId}`,
        activityKey,
        activityName: plan.activityName,
        productId,
        localProductId: cleanText(local.localProductId || local.id),
        productName: cleanText(product.productName || local.title || local.rawTitle).slice(0, 120),
        imageUrl: cleanText(product.imageUrl).slice(0, 500),
        skuCount: calculations.length,
        status: safe ? "enroll" : "blocked",
        raised: safe && calculations.some((calc) => calc.raised),
        reason: safe
          ? (calculations.find((calc) => calc.raised)?.reason || "按 Temu 建议价报")
          : (unsafe?.reason || "活动价格数据不全"),
        cost: rangeOf(calculations.map((calc) => calc.cost).filter((value) => value > 0)),
        daily: rangeOf(calculations.map((calc) => calc.dailyPrice).filter((value) => value > 0)),
        suggested: rangeOf(calculations.map((calc) => calc.suggestedPrice).filter((value) => value > 0)),
        price: safe ? rangeOf(calculations.map((calc) => calc.finalPrice)) : { min: 0, max: 0 },
        profit: safe ? rangeOf(calculations.map((calc) => calc.profit)) : { min: 0, max: 0 },
      };
      rows.push(row);
      if (!safe) continue;
      const productPayload = {
        productId: product.rawProductId ?? productId,
        activityStock: Math.max(1, Math.floor(Number(product.activityStock) || 1)),
        sessionIds: Array.isArray(product.sessionIds) ? product.sessionIds : [],
      };
      if (pricingMode === "half") productPayload.siteInfoList = builtSites;
      else productPayload.skcList = builtSites[0] ? builtSites[0].skcList : [];
      plan.products.push({ rowId: row.id, payload: productPayload });
    }
    if (plan.products.length || rows.some((row) => row.activityKey === activityKey)) plans.push(plan);
  }
  const activityCounts = plans.map((plan) => ({
    activityKey: plan.activityKey,
    activityName: plan.activityName,
    endTime: plan.endTime,
    enroll: plan.products.length,
    blocked: rows.filter((row) => row.activityKey === plan.activityKey && row.status === "blocked").length,
  }));
  const core = {
    mallId: cleanText(mallId),
    pricingMode: pricingMode === "full" ? "full" : "half",
    rule,
    rows: rows.map((row) => [row.id, row.status, row.price, row.profit]),
  };
  return {
    policyVersion: ACTIVITY_PREVIEW_POLICY_VERSION,
    fingerprint: fingerprint(core),
    createdAt: new Date(nowMs).toISOString(),
    mallId: cleanText(mallId),
    storeName: cleanText(storeName).slice(0, 80),
    pricingMode: pricingMode === "full" ? "full" : "half",
    rule,
    activityCount: plans.length,
    enrollCount: rows.filter((row) => row.status === "enroll").length,
    blockedCount: rows.filter((row) => row.status === "blocked").length,
    enrolledCount,
    notOwnCount,
    notOwnProductCount: notOwnIds.size,
    heldBackCount,
    activityCounts,
    rows,
    plans,
  };
}

// 客户确认后要提交的批次：只报勾上的活动，每批最多 100 个商品。
function activitySubmissionBatches(preview, activityKeys = null) {
  const wanted = Array.isArray(activityKeys) && activityKeys.length ? new Set(activityKeys.map(cleanText)) : null;
  const batches = [];
  for (const plan of Array.isArray(preview?.plans) ? preview.plans : []) {
    if (wanted && !wanted.has(plan.activityKey)) continue;
    for (let offset = 0; offset < plan.products.length; offset += ACTIVITY_SUBMIT_BATCH) {
      const group = plan.products.slice(offset, offset + ACTIVITY_SUBMIT_BATCH);
      const body = { activityType: plan.activityType, productList: group.map((item) => item.payload) };
      if (plan.activityThematicId != null) body.activityThematicId = plan.activityThematicId;
      batches.push({
        activityKey: plan.activityKey,
        activityName: plan.activityName,
        productIds: group.map((item) => cleanText(item.payload.productId)),
        rowIds: group.map((item) => item.rowId),
        body,
      });
    }
  }
  return batches;
}

// Temu 说“不符合报名条件/不在邀约范围”的，算条件不符，不算失败。
function isActivityEligibilityRejection(message) {
  const text = String(message || "");
  if (/登录|认证|身份|权限|无权|店铺.*(?:变化|切换|不一致)|限流|频繁|操作过快|超时|网络|连接|系统|服务异常|参数|折扣|价格|申报价|未确认|login|auth|permission|denied|forbidden|rate.?limit|timeout|network|HTTP\s*[45]/i.test(text)) return false;
  return /首次加站时间不满足报名要求|(?:不符合|不满足)(?:本次|当前|该)?活动(?:的)?(?:报名|参与)?(?:条件|要求)|(?:不在|未在).{0,12}(?:邀约|邀请|可报名)范围|(?:未被|未)(?:活动)?邀约/.test(text);
}

// 按 Temu 报名接口的返回，判断这批里每个商品报上没有。拿不准的一律记“待确认”，不让客户重复报。
function activitySubmissionResults(productIds = [], response = {}) {
  const result = response && response.result || {};
  const ids = (Array.isArray(productIds) ? productIds : []).map(cleanText);
  const idSet = new Set(ids);
  const failureEntries = Array.isArray(result.failList) ? result.failList : [];
  const failures = new Map(failureEntries
    .filter((item) => item && idSet.has(cleanText(item.productId)))
    .map((item) => [cleanText(item.productId), cleanText(item.failMsg) || "商品没通过 Temu 活动校验"]));
  const enrollIds = result.productId2EnrollIdMap || {};
  const validCount = (value) => (typeof value === "number" || (typeof value === "string" && value.trim() !== ""))
    && Number.isInteger(Number(value)) && Number(value) >= 0;
  const completeCounts = validCount(result.successCount) && validCount(result.failCount)
    && Number(result.successCount) + Number(result.failCount) === ids.length
    && Number(result.failCount) === failures.size
    && failureEntries.every((item) => item && idSet.has(cleanText(item.productId)));
  return ids.map((productId) => {
    if (failures.has(productId)) {
      if (Number(enrollIds[productId]) > 0) return { productId, status: "unverified", error: "Temu 同时说报上了又说失败，请到 Temu 活动页核对，先别重复报" };
      const error = failures.get(productId);
      return { productId, status: isActivityEligibilityRejection(error) ? "ineligible" : "failed", error };
    }
    if (Number(enrollIds[productId]) > 0 || completeCounts) return { productId, status: "success" };
    return { productId, status: "unverified", error: "Temu 没返回完整的报名结果，请到 Temu 活动页核对，先别重复报" };
  });
}

const ACTIVITY_OUTCOMES = new Set(["success", "failed", "ineligible", "unverified"]);

function buildActivityRecords({ preview = null, results = [], submittedAt = "" } = {}) {
  const at = cleanText(submittedAt) || new Date().toISOString();
  const rowsById = new Map((Array.isArray(preview?.rows) ? preview.rows : []).map((row) => [row.id, row]));
  const plansByKey = new Map((Array.isArray(preview?.plans) ? preview.plans : []).map((plan) => [plan.activityKey, plan]));
  const output = [];
  for (const item of Array.isArray(results) ? results : []) {
    const row = rowsById.get(cleanText(item?.rowId));
    if (!row) continue;
    const { activityKey, productId } = row;
    const plan = plansByKey.get(activityKey) || {};
    const outcome = ACTIVITY_OUTCOMES.has(item.status) ? item.status : "unverified";
    output.push({
      id: `${at}:${row.id}`,
      at,
      mallId: cleanText(preview.mallId),
      storeName: cleanText(preview.storeName).slice(0, 80),
      activityKey,
      activityName: row.activityName,
      endMs: Number(plan.endMs || 0),
      productId,
      localProductId: row.localProductId,
      productName: row.productName,
      imageUrl: row.imageUrl,
      price: row.price.min,
      priceMax: row.price.max,
      profit: row.profit.min,
      cost: row.cost.min,
      raised: row.raised === true,
      outcome,
      error: outcome === "success" ? "" : cleanText(item.error).slice(0, 200),
    });
  }
  return output;
}

function mergeActivityRecords(current = [], next = [], limit = ACTIVITY_RECORD_LIMIT) {
  return [...(Array.isArray(next) ? next : []), ...(Array.isArray(current) ? current : [])]
    .filter((record) => record && typeof record === "object")
    .slice(0, Math.max(1, Number(limit) || ACTIVITY_RECORD_LIMIT));
}

// inRange：中控台按自然日选时段时由引擎传进来；不传就按最近 days 天。
function summarizeActivityRecords(records = [], { days = 30, mallId = "", nowMs = Date.now(), inRange = null } = {}) {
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
      raised: success.filter((record) => record.raised).length,
      failed: count("failed"),
      ineligible: count("ineligible"),
      unverified: count("unverified"),
      activities: new Set(success.map((record) => record.activityKey)).size,
      avgProfit: success.length ? money(success.reduce((sum, record) => sum + Number(record.profit || 0), 0) / success.length) : 0,
    },
    stores: [...stores.entries()].map(([id, name]) => ({ mallId: id, storeName: name })),
    records: list.slice(0, 300),
  };
}

const api = {
  ACTIVITY_PREVIEW_POLICY_VERSION,
  ACTIVITY_RECORD_LIMIT,
  activitySubmissionBatches,
  activitySubmissionResults,
  buildActivityPreview,
  buildActivityRecords,
  calculateActivityPrice,
  heldEnrollments,
  isActivityEligibilityRejection,
  mergeActivityRecords,
  activityRuleText,
  normalizeActivityRule,
  summarizeActivityRecords,
};

if (typeof module !== "undefined" && module.exports) module.exports = api;
else globalThis.OpsActivity = api;
})();
