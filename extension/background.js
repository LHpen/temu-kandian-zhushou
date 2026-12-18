// Temu 看店助手后台。读写 Temu 的部分在 temu-adapter.js；
// 算价、记数据都在插件里本地做（core/engine.js），数据只存在这个浏览器里，不连任何服务器。
// 管：一键核价、报活动、流量加速、同步售后、一键自动运营；点插件图标打开侧栏（side.html），侧栏里能打开大页面（dashboard.html）。
importScripts(
  "core/shim.js",
  "core/pricing.js",
  "core/activity.js",
  "core/flow.js",
  "core/after-sales.js",
  "core/shop.js",
  "core/engine.js",
  "temu-adapter.js",
  "backup.js",
);

// 提交后 Temu 是慢慢生效的，这段时间同一张核价单还会显示“待核价”。
// 记住刚提交过的（核价单 + 第几轮），半小时内不再拿出来，防止重复提交。
const RECENT_SUBMIT_KEY = "kukuPricingRecentSubmits";
const RECENT_SUBMIT_TTL_MS = 30 * 60 * 1000;
const engine = OpsEngine.createEngine(OpsEngine.chromeStorage());
const backups = OpsBackup.createBackup({ chrome, engine });
backups.start();

function cleanText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

// 算价、记录都交给本地引擎。
async function callKuku(path, body = {}) {
  return engine.call(path, body);
}

// 中控台页面：dashboard.html#页签
async function openDashboard(tab = "") {
  const url = chrome.runtime.getURL(`dashboard.html${tab ? `#${tab}` : ""}`);
  // 已经开着中控台就切过去，不重复开（getContexts 不用额外权限就能找到插件自己的页面）。
  const contexts = await chrome.runtime.getContexts({ contextTypes: ["TAB"] }).catch(() => []);
  const existing = contexts.find((item) => String(item.documentUrl || "").startsWith(chrome.runtime.getURL("dashboard.html")) && item.tabId >= 0);
  if (existing) {
    await chrome.tabs.update(existing.tabId, { active: true, url });
    if (existing.windowId >= 0) await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
    return;
  }
  await chrome.tabs.create({ url });
}

// 已经开着 Temu 卖家后台就切过去，不刷新（客户可能正填着东西）；没开着、或那页还没装上插件的，另开一页。
async function openTemuMenu() {
  const tabs = (await chrome.tabs.query({ url: "https://*.temu.com/*" })).filter((tab) => KukuTemuAdapter.temuSellerOrigin(tab.url));
  tabs.sort((a, b) => Number(b.active) - Number(a.active) || Number(b.lastAccessed || 0) - Number(a.lastAccessed || 0));
  for (const tab of tabs) {
    const reply = await chrome.tabs.sendMessage(tab.id, { type: "kuku-open-menu" }).catch(() => null);
    if (!reply?.ok) continue;
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
    return;
  }
  const tab = await chrome.tabs.create({ url: KukuTemuAdapter.ACTIVITY_PAGE_URL });
  await chrome.storage.local.set({ [PENDING_GO_KEY]: { tabId: tab.id, mode: "menu", at: Date.now() } });
}

// 点插件图标开侧栏：侧栏只用来看图、用对话了解店铺，Temu 上的操作在页面的「运营」按钮里。
// 浏览器不支持侧栏的，直接开大页面。
if (chrome.sidePanel?.setPanelBehavior) chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
else chrome.action.onClicked.addListener(() => { openDashboard().catch(() => {}); });

async function loadRecentSubmits() {
  const stored = await chrome.storage.local.get(RECENT_SUBMIT_KEY);
  const now = Date.now();
  return Object.fromEntries(Object.entries(stored[RECENT_SUBMIT_KEY] || {})
    .filter(([, entry]) => now - Number(entry?.at || 0) < RECENT_SUBMIT_TTL_MS));
}

async function rememberSubmits(mallId, decisions) {
  const recent = await loadRecentSubmits();
  const at = Date.now();
  for (const decision of decisions) {
    recent[`${mallId}:${decision.priceOrderId}`] = { times: Number(decision.officialTimes || 0), at };
  }
  await chrome.storage.local.set({ [RECENT_SUBMIT_KEY]: recent });
}

async function forgetSubmits(mallId, decisions) {
  const recent = await loadRecentSubmits();
  for (const decision of decisions) delete recent[`${mallId}:${decision.priceOrderId}`];
  await chrome.storage.local.set({ [RECENT_SUBMIT_KEY]: recent });
}

async function setBadge(tabId, total) {
  if (!tabId) return;
  const text = total > 0 ? (total > 99 ? "99+" : String(total)) : "";
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#e8590c" });
    await chrome.action.setBadgeText({ tabId, text });
  } catch {}
}

function errorPayload(error) {
  return { ok: false, code: error?.code || "", error: cleanText(error?.message || error) || "出错了，请重试" };
}

async function handleCount(tabId) {
  const result = await KukuTemuAdapter.countPending(tabId);
  await setBadge(tabId, result.total);
  return { ok: true, total: result.total };
}

async function handlePreview(tabId, tabUrl = "") {
  // 美国站读不到核价单（Temu 回 403），核价在全球站做，带过去接着做。
  if (/^https:\/\/agentseller-us\.temu\.com\//i.test(tabUrl)) return { ok: true, needsPage: true, pageUrl: KukuTemuAdapter.ACTIVITY_PAGE_URL };
  const read = await KukuTemuAdapter.readPending(tabId);
  await setBadge(tabId, read.total);
  const recent = await loadRecentSubmits();
  const held = new Set();
  const items = read.items.filter((item) => {
    const entry = recent[`${read.mallId}:${item.priceOrderId}`];
    if (entry && entry.times === Number(item.times || 0)) {
      held.add(item.priceOrderId);
      return false;
    }
    return true;
  });
  const justSubmitted = held.size;
  if (!items.length) return { ok: true, empty: true, storeName: read.storeName, justSubmitted };
  const data = await callKuku("/api/saas/plugin/temu-pricing/preview", { ...read, items });
  if (data.needsRule) return { ok: true, needsRule: true, storeName: read.storeName };
  return { ok: true, preview: data.preview, capped: read.capped, justSubmitted };
}

async function handleSubmit(tabId, previewFingerprint) {
  const plan = await callKuku("/api/saas/plugin/temu-pricing/plan", { previewFingerprint });
  let verification;
  // 先记下再提交：就算中途插件被浏览器关掉，这批也不会马上被再交一次。
  await rememberSubmits(plan.mallId, plan.decisions);
  try {
    verification = await KukuTemuAdapter.submitPlan(tabId, plan);
  } catch (error) {
    // 还没往 Temu 发任何东西就停了的，放开，客户可以马上重来。
    if (error?.code === "NOT_SUBMITTED") await forgetSubmits(plan.mallId, plan.decisions).catch(() => {});
    await callKuku("/api/saas/plugin/temu-pricing/result", {
      jobId: plan.jobId,
      success: false,
      error: cleanText(error?.message || error) || "Temu 提交失败",
    }).catch(() => {});
    throw error;
  }
  await callKuku("/api/saas/plugin/temu-pricing/result", { jobId: plan.jobId, success: true, result: verification });
  const counts = { agree: 0, reprice: 0, reject: 0 };
  const applied = new Set(verification.appliedIds.map(String));
  for (const decision of plan.decisions) {
    if (applied.has(String(decision.priceOrderId)) && counts[decision.action] != null) counts[decision.action] += 1;
  }
  handleCount(tabId).catch(() => {});
  return {
    ok: true,
    counts,
    applied: verification.appliedIds.length,
    waiting: verification.pendingIds.length + verification.unknownIds.length,
  };
}

// ---- 报活动 ----
// 报名结果没记进引擎时先存着，下次读活动前补记，免得不知道已经报过、又报一次。
const PENDING_ACTIVITY_RESULT_KEY = "kukuActivityPendingResult";

function progressReporter(tabId) {
  return (text) => {
    try {
      chrome.tabs.sendMessage(tabId, { type: "kuku-progress", text: cleanText(text) }, () => void chrome.runtime.lastError);
    } catch {}
  };
}

async function flushPendingActivityResult() {
  const stored = await chrome.storage.local.get(PENDING_ACTIVITY_RESULT_KEY);
  const pending = stored[PENDING_ACTIVITY_RESULT_KEY];
  if (!pending) return;
  try {
    await callKuku("/api/saas/plugin/temu-activity/result", pending);
  } catch (error) {
    // 引擎说这次已经过期（半小时）就不再补了。
    if (!/过期/.test(String(error?.message || ""))) throw error;
  }
  await chrome.storage.local.remove(PENDING_ACTIVITY_RESULT_KEY);
}

async function handleActivityPreview(tabId) {
  await flushPendingActivityResult().catch(() => {});
  const report = progressReporter(tabId);
  report("正在读取这家店能报的活动…");
  let read;
  try {
    read = await KukuTemuAdapter.readActivities(tabId, report);
  } catch (error) {
    if (error?.code === "ACTIVITY_PAGE_REQUIRED") return { ok: true, needsActivityPage: true, activityPageUrl: KukuTemuAdapter.ACTIVITY_PAGE_URL };
    throw error;
  }
  if (!read.activityCount) return { ok: true, empty: true, storeName: read.storeName };
  report("正在按你的成本和利润要求算报名价…");
  const data = await callKuku("/api/saas/plugin/temu-activity/preview", {
    mallId: read.mallId,
    storeName: read.storeName,
    pricingMode: read.pricingMode,
    activities: read.activities,
  });
  if (data.needsRule) return { ok: true, needsRule: true, storeName: read.storeName };
  return { ok: true, preview: data.preview, readErrors: read.readErrors, activityCount: read.activityCount };
}

async function handleActivitySubmit(tabId, previewFingerprint, activityKeys) {
  const plan = await callKuku("/api/saas/plugin/temu-activity/plan", { previewFingerprint, activityKeys });
  const report = progressReporter(tabId);
  let outcome;
  try {
    outcome = await KukuTemuAdapter.submitActivityPlan(tabId, plan, report);
  } catch (error) {
    if (error?.code === "NOT_SUBMITTED") await callKuku("/api/saas/plugin/temu-activity/result", { jobId: plan.jobId, batches: [] }).catch(() => {});
    throw error;
  }
  const resultBody = { jobId: plan.jobId, batches: outcome.reports };
  let summary;
  try {
    summary = await callKuku("/api/saas/plugin/temu-activity/result", resultBody);
  } catch (error) {
    await chrome.storage.local.set({ [PENDING_ACTIVITY_RESULT_KEY]: resultBody });
    throw new Error(`已经在 Temu 报了名，但结果没存下来（${cleanText(error?.message)}）。下次点“报活动”会自动补交，先别在 Temu 重复报`);
  }
  return {
    ok: true,
    counts: summary.counts,
    errors: summary.errors || [],
    stopReason: outcome.stopReason,
    notSentBatches: outcome.total - outcome.reports.length + outcome.reports.filter((item) => item.notSent).length,
  };
}

// ---- 流量加速 ----
const PENDING_FLOW_RESULT_KEY = "kukuFlowPendingResult";
const PENDING_GO_KEY = "kukuPendingGo";

async function flushPendingFlowResult() {
  const stored = await chrome.storage.local.get(PENDING_FLOW_RESULT_KEY);
  const pending = stored[PENDING_FLOW_RESULT_KEY];
  if (!pending) return;
  try {
    await callKuku("/api/saas/plugin/temu-flow/result", pending);
  } catch (error) {
    if (!/过期/.test(String(error?.message || ""))) throw error;
  }
  await chrome.storage.local.remove(PENDING_FLOW_RESULT_KEY);
}

async function handleFlowPreview(tabId, tabUrl) {
  await flushPendingFlowResult().catch(() => {});
  const report = progressReporter(tabId);
  let list;
  try {
    list = await KukuTemuAdapter.readFlowList(tabId, report);
  } catch (error) {
    if (error?.code === "FLOW_PAGE_REQUIRED") return { ok: true, needsFlowPage: true, flowPageUrl: KukuTemuAdapter.flowPageUrl(tabUrl) };
    throw error;
  }
  if (!list.rows.length) return { ok: true, empty: true, storeName: list.storeName, total: list.total };
  report("正在找出填了进价的商品…");
  const matched = await callKuku("/api/saas/plugin/temu-flow/match", {
    mallId: list.mallId,
    storeName: list.storeName,
    items: list.rows.map(({ productId, siteId, goodsName, listedAt }) => ({ productId, siteId, goodsName, listedAt })),
  });
  if (matched.needsRule) return { ok: true, needsRule: true, storeName: list.storeName };
  if (!matched.own?.length) {
    return { ok: true, empty: true, storeName: list.storeName, total: list.total, notOwnCount: matched.notOwnCount, heldCount: matched.heldCount, newCount: matched.newCount };
  }
  const tiers = await KukuTemuAdapter.readFlowTiers(tabId, list.mallId, matched.own, report);
  const byKey = new Map(list.rows.map((row) => [`${row.productId}:${row.siteId}`, row]));
  report("正在按你的成本和利润要求判断…");
  const data = await callKuku("/api/saas/plugin/temu-flow/preview", {
    mallId: list.mallId,
    storeName: list.storeName,
    notOwnCount: matched.notOwnCount,
    newCount: matched.newCount,
    items: tiers.map((tier) => {
      const row = byKey.get(`${tier.productId}:${tier.siteId}`) || {};
      return { ...tier, siteName: row.siteName, goodsName: row.goodsName, imageUrl: row.imageUrl };
    }),
  });
  if (data.needsRule) return { ok: true, needsRule: true, storeName: list.storeName };
  return { ok: true, preview: data.preview };
}

async function handleFlowSubmit(tabId, previewFingerprint, rowIds) {
  const plan = await callKuku("/api/saas/plugin/temu-flow/plan", { previewFingerprint, rowIds });
  const report = progressReporter(tabId);
  let outcome;
  try {
    outcome = await KukuTemuAdapter.submitFlowPlan(tabId, plan, report);
  } catch (error) {
    if (error?.code === "NOT_SUBMITTED") await callKuku("/api/saas/plugin/temu-flow/result", { jobId: plan.jobId, results: [] }).catch(() => {});
    throw error;
  }
  const resultBody = { jobId: plan.jobId, results: outcome.results };
  let summary;
  try {
    summary = await callKuku("/api/saas/plugin/temu-flow/result", resultBody);
  } catch (error) {
    await chrome.storage.local.set({ [PENDING_FLOW_RESULT_KEY]: resultBody });
    throw new Error(`已经在 Temu 开了流量加速，但结果没存下来（${cleanText(error?.message)}）。下次点“流量加速”会自动补交，先别在 Temu 重复开`);
  }
  return { ok: true, counts: summary.counts, errors: summary.errors || [], stopReason: outcome.stopReason, notSent: outcome.notSent };
}

// ---- 店铺数据：在「商品流量」页读全店今天、昨天、近 7 天、近 30 天的流量、出单，存下来给看板用，只读。----
async function handleShopSync(tabId, tabUrl) {
  const report = progressReporter(tabId);
  let data;
  try {
    data = await KukuTemuAdapter.readShopTraffic(tabId, report);
  } catch (error) {
    if (error?.code === "FLOW_PAGE_REQUIRED") return { ok: true, needsPage: true, pageUrl: KukuTemuAdapter.flowPageUrl(tabUrl) };
    throw error;
  }
  if (!data.week.rows.length) return { ok: true, empty: true, storeName: data.storeName };
  report("正在保存…");
  const saved = await callKuku("/api/saas/plugin/temu-shop/result", data);
  return { ok: true, storeName: data.storeName, saved: saved.saved, orders: saved.orders, focus: saved.focus, missed: data.missed };
}

// ---- 一键自动运营：全自动，不用确认----
// 先同步店铺数据，再依次做核价、报活动、流量加速，每一步都按客户在中控台设好的规则直接提交；一步出错记下来接着做下一步。
// 核价和报活动在全球站营销活动页上做，流量加速在商品流量页上做，插件自己把这个标签页跳过去。
const AUTO_KEY = "kukuAutoRun";
// 最近一次跑的结果，给侧栏的「今天自动化」看；上面那份 Temu 页面看过就删，这份一直留着。
const LAST_RUN_KEY = "ops.autoRun";
let autoRunning = false;
let autoStopRequested = false;

const pauseMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---- 售后：在 Temu「退货退款」页读近 90 天的售后单交给引擎，只看不处理。----
// 已经读过金额、状态也没变的单不再读详情（读详情每单要停 1.2 秒）；一次最多读 300 单详情，剩下的下次同步接着读。
const AFTER_SALES_DAYS = 90;
const AFTER_SALES_DETAIL_LIMIT = 300;

async function handleAfterSalesSync(tabId, tabUrl) {
  if (!KukuTemuAdapter.onAfterSalesPage(tabUrl)) {
    return { ok: true, needsPage: true, pageUrl: KukuTemuAdapter.afterSalesPageUrl(tabUrl) };
  }
  const report = progressReporter(tabId);
  report("正在读 Temu 店铺…");
  const context = await KukuTemuAdapter.readAfterSalesContext(tabId);
  if (context.empty) return { ok: true, empty: true, storeName: context.storeName };
  const mallId = cleanText(context.mallId);
  const storeName = cleanText(context.storeName).slice(0, 80);
  const sinceMs = Date.now() - AFTER_SALES_DAYS * 24 * 60 * 60 * 1000;
  const list = await KukuTemuAdapter.readAfterSaleList(tabId, mallId, sinceMs, report);
  const rows = list.rows.filter((row) => {
    const time = KukuTemuAdapter.parseTemuTime(row.requestedAt);
    return !Number.isFinite(time) || time >= sinceMs;
  });
  report("正在对照已经存过的售后单…");
  const known = (await callKuku("/api/saas/plugin/temu-after-sales/known", { mallId })).known || {};
  const needDetail = rows.filter((row) => row.items.some((item) => {
    const old = known[item.sn];
    return !old || !old.amountRead || old.statusText !== row.statusText;
  }));
  const details = new Map();
  const detailRows = needDetail.slice(0, AFTER_SALES_DETAIL_LIMIT);
  let detailFailed = 0;
  for (let index = 0; index < detailRows.length; index += 1) {
    report(`正在读退款金额 ${index + 1}/${detailRows.length}…`);
    try {
      details.set(detailRows[index].parentSn, await KukuTemuAdapter.readAfterSaleDetail(tabId, mallId, detailRows[index], report));
    } catch (error) {
      if (error?.code === "STORE_CHANGED" || error?.code === "RATE_LIMITED") throw error;
      detailFailed += 1;
    }
  }
  const isoTime = (value) => {
    const time = KukuTemuAdapter.parseTemuTime(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : "";
  };
  const items = [];
  for (const row of rows) {
    const detail = details.get(row.parentSn);
    for (const item of row.items) {
      if (!item.sn) continue;
      const full = detail?.items.find((entry) => entry.sn === item.sn);
      const amount = KukuTemuAdapter.parseAfterSaleAmount(full?.refundAmount) || KukuTemuAdapter.parseAfterSaleAmount(full?.requestedAmount);
      items.push({
        id: item.sn,
        parentSn: row.parentSn,
        orderSn: row.orderSn,
        productName: item.goodsName,
        imageUrl: item.thumb,
        spuId: item.spuId,
        skuId: item.skuId,
        skuText: item.goodsSpec,
        siteName: row.region,
        quantity: item.quantity,
        typeText: row.typeText,
        reason: item.reason || row.reason,
        statusText: detail?.statusText || row.statusText,
        appliedAt: isoTime(row.requestedAt) || isoTime(detail?.createdAt),
        refundedAt: isoTime(row.refundedAt),
        ...(amount ? { refundAmount: amount.amount, currency: amount.currency, amountRead: true } : {}),
      });
    }
  }
  report("正在保存…");
  const saved = await callKuku("/api/saas/plugin/temu-after-sales/result", {
    mallId,
    storeName,
    from: new Date(sinceMs).toISOString(),
    to: new Date().toISOString(),
    items,
  });
  return {
    ok: true,
    storeName,
    total: rows.length,
    saved: saved.saved,
    pending: saved.pending,
    linked: saved.linked,
    detailLeft: Math.max(0, needDetail.length - detailRows.length) + detailFailed,
  };
}

function onTargetPage(tabUrl, target) {
  try {
    const url = new URL(String(tabUrl || ""));
    if (target === "activity") return url.hostname === "agentseller.temu.com" && url.pathname.startsWith("/activity/");
    return url.pathname === "/main/flux-analysis";
  } catch {
    return false;
  }
}

async function goToPage(tabId, target, url) {
  const tab = await chrome.tabs.get(tabId);
  if (onTargetPage(tab.url, target)) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error("打开 Temu 页面超时，可能要重新登录 Temu")); }, 45000);
    const listener = (id, info, updated) => {
      if (id === tabId && info.status === "complete" && onTargetPage(updated.url, target)) { cleanup(); resolve(); }
    };
    const cleanup = () => { clearTimeout(timer); chrome.tabs.onUpdated.removeListener(listener); };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.update(tabId, { url }).catch((error) => { cleanup(); reject(error); });
  });
  // 等页面自己的脚本跑起来、查一遍列表（签名要从页面拿）。
  await pauseMs(3500);
}

async function saveAuto(state) {
  const { running = false, text = "", results } = state;
  await chrome.storage.local.set({ [AUTO_KEY]: { ...state, at: Date.now() }, [LAST_RUN_KEY]: { running, text, results, at: Date.now() } });
}
async function lastAutoRun() {
  const state = (await chrome.storage.local.get(LAST_RUN_KEY))[LAST_RUN_KEY];
  // 写着在跑、其实后台被浏览器停过：算中途断了。
  return state ? { ...state, running: state.running && autoRunning, broken: state.running && !autoRunning } : null;
}

function autoStepFailed(name, error) {
  return { name, status: "fail", text: cleanText(error?.message || error) || "出错了" };
}

async function runAutoPricing(tabId) {
  const preview = await handlePreview(tabId);
  if (preview.needsRule) return { name: "核价", status: "skip", text: "还没在中控台设利润要求，跳过" };
  if (preview.empty) return { name: "核价", status: "skip", text: preview.justSubmitted ? `${preview.justSubmitted} 个刚提交过，等 Temu 处理` : "没有待核价的商品" };
  const ready = Number(preview.preview?.readyCount || 0);
  if (!ready) return { name: "核价", status: "skip", text: "待核价的商品都还没填进价，去中控台「商品成本」填" };
  const done = await handleSubmit(tabId, preview.preview.fingerprint);
  const c = done.counts || {};
  return { name: "核价", status: "done", text: `同意 ${c.agree || 0}，重报 ${c.reprice || 0}，拒绝 ${c.reject || 0}${done.waiting ? `，${done.waiting} 个等 Temu 确认` : ""}` };
}

async function runAutoActivity(tabId) {
  const preview = await handleActivityPreview(tabId);
  if (preview.needsRule) return { name: "报活动", status: "skip", text: "还没在中控台设报活动规则，跳过" };
  if (preview.empty) return { name: "报活动", status: "skip", text: "现在没有能报的活动" };
  const keys = (preview.preview?.activities || []).filter((item) => Number(item.enroll || 0) > 0).map((item) => item.activityKey);
  const { needShop, newCount } = preview.preview || {};
  if (!keys.length) return { name: "报活动", status: needShop ? "fail" : "skip", text: needShop ? "店铺数据没读到，分不出新品，先没报" : `没有够赚的商品可报${newCount ? `，${newCount} 次是新品` : ""}` };
  const done = await handleActivitySubmit(tabId, preview.preview.fingerprint, keys);
  const c = done.counts || {};
  const parts = [`报上 ${c.success || 0} 个`];
  if (c.ineligible) parts.push(`不符合活动条件 ${c.ineligible} 个`);
  if (c.failed) parts.push(`失败 ${c.failed} 个`);
  if (c.unverified) parts.push(`${c.unverified} 个 Temu 没确认`);
  if (done.stopReason) parts.push(`中途停下：${cleanText(done.stopReason)}`);
  return { name: "报活动", status: "done", text: parts.join("，") };
}

async function runAutoFlow(tabId, tabUrl) {
  const preview = await handleFlowPreview(tabId, tabUrl);
  if (preview.needsRule) return { name: "流量加速", status: "skip", text: "还没在中控台设流量加速规则，跳过" };
  if (preview.empty) return { name: "流量加速", status: "skip", text: `没有填了进价、能开加速的商品${preview.newCount ? `，${preview.newCount} 个新品先不开` : ""}` };
  const rowIds = (preview.preview?.rows || []).filter((row) => row.status === "boost").map((row) => row.id);
  if (!rowIds.length) return { name: "流量加速", status: "skip", text: "加速后都不够赚，一个没开" };
  const done = await handleFlowSubmit(tabId, preview.preview.fingerprint, rowIds);
  const c = done.counts || {};
  const parts = [`开了 ${c.success || 0} 个`];
  if (c.blocked) parts.push(`开之前价变了没开 ${c.blocked} 个`);
  if (c.failed) parts.push(`失败 ${c.failed} 个`);
  if (c.unverified) parts.push(`${c.unverified} 个 Temu 没确认`);
  if (done.stopReason) parts.push(`中途停下：${cleanText(done.stopReason)}`);
  return { name: "流量加速", status: "done", text: parts.join("，") };
}

async function runAutoShop(tabId, tabUrl) {
  const done = await handleShopSync(tabId, tabUrl);
  if (done.needsPage) return { name: "店铺数据", status: "fail", text: "没打开商品流量页" };
  if (done.empty) return { name: "店铺数据", status: "skip", text: "店里还没有商品流量" };
  return { name: "店铺数据", status: "done", text: `读了 ${done.saved} 个商品，近 7 天出 ${done.orders} 单` };
}

async function handleAutoRun(tabId) {
  if (autoRunning) throw new Error("一键自动运营已经在跑了");
  autoRunning = true;
  autoStopRequested = false;
  const results = [];
  const report = progressReporter(tabId);
  const say = async (text) => { report(text); await saveAuto({ tabId, running: true, text, results }); };
  // 等待和翻页时 Chrome 可能把插件后台停掉，隔一会儿调一次插件接口让它别睡。
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError), 20000);
  // 店铺数据放最前：报活动要靠它认出哪些是刚上架的新品。
  const steps = [
    { name: "店铺数据", page: "flow", run: async () => runAutoShop(tabId, (await chrome.tabs.get(tabId)).url) },
    { name: "核价", page: "activity", run: () => runAutoPricing(tabId) },
    { name: "报活动", page: "activity", run: () => runAutoActivity(tabId) },
    { name: "流量加速", page: "flow", run: async () => runAutoFlow(tabId, (await chrome.tabs.get(tabId)).url) },
  ];
  // 美国站和全球站各记各的店（可能一边是 A 店、一边是 B 店），只做第一步那家，别做到另一家去。
  let store = null;
  try {
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index];
      if (autoStopRequested) { results.push({ name: step.name, status: "skip", text: "你停下了，没做" }); continue; }
      try {
        await say(`第 ${index + 1}/${steps.length} 步 ${step.name}：打开页面…`);
        const url = step.page === "activity" ? KukuTemuAdapter.ACTIVITY_PAGE_URL : KukuTemuAdapter.flowPageUrl(KukuTemuAdapter.ACTIVITY_PAGE_URL);
        await goToPage(tabId, step.page, url);
        await say(`第 ${index + 1}/${steps.length} 步 ${step.name}：正在读…`);
        const now = await KukuTemuAdapter.readContext(tabId);
        store ??= now;
        if (cleanText(now.mallId) !== cleanText(store.mallId)) {
          results.push({ name: step.name, status: "fail", text: `${now.storeName && store.storeName ? `这边选的是「${cleanText(now.storeName)}」，前面做的是「${cleanText(store.storeName)}」` : "这边选的和前面做的不是同一家店"}，没做。在 Temu 右上角换成同一家店再跑` });
        } else results.push(await step.run());
      } catch (error) {
        results.push(autoStepFailed(step.name, error));
      }
      await saveAuto({ tabId, running: true, text: "", results });
      if (index < steps.length - 1) await pauseMs(2000);
    }
  } finally {
    clearInterval(keepAlive);
    autoRunning = false;
    await saveAuto({ tabId, running: false, done: true, results });
    try { chrome.tabs.sendMessage(tabId, { type: "kuku-auto-done", results }, () => void chrome.runtime.lastError); } catch {}
  }
  return { ok: true, results };
}

async function autoStatus(tabId) {
  const state = (await chrome.storage.local.get(AUTO_KEY))[AUTO_KEY];
  if (!state || state.tabId !== tabId) return { ok: true };
  // 插件后台被浏览器重启过：记录还写着“在跑”，其实已经停了。
  if (state.running && !autoRunning) return { ok: true, done: true, results: [...(state.results || []), { name: "自动运营", status: "fail", text: "插件中途被浏览器停掉了，没做完的请再点一次" }] };
  if (state.done && Date.now() - Number(state.at || 0) > 10 * 60 * 1000) return { ok: true };
  return { ok: true, running: Boolean(state.running), done: Boolean(state.done), text: state.text || "", results: state.results || [] };
}

async function sessionStatus() {
  return { ok: true, signedIn: true, version: chrome.runtime.getManifest().version };
}

const LONG_TASK_TYPES = new Set(["kuku-shop-sync", "kuku-after-sales-sync", "kuku-count", "kuku-preview", "kuku-submit", "kuku-activity-preview", "kuku-activity-submit", "kuku-flow-preview", "kuku-flow-submit"]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  const type = message?.type;
  const run = async () => {
    if (type === "kuku-status") return sessionStatus();
    if (type === "kuku-open-site") {
      await openDashboard(cleanText(message.tab));
      return { ok: true };
    }
    // 中控台页面调本地引擎（只认插件自己的页面）。
    if (type === "ops-dashboard") {
      if (sender.id !== chrome.runtime.id || !String(sender.url || "").startsWith(chrome.runtime.getURL(""))) throw new Error("只接受插件自己的页面");
      return { ok: true, data: await engine.call(cleanText(message.path), message.body || {}) };
    }
    // 侧栏里点「去 Temu 运营」：只打开页面、展开「运营」菜单，做哪样由客户在 Temu 页面上点。
    if (type === "ops-open-temu") {
      if (sender.id !== chrome.runtime.id || !String(sender.url || "").startsWith(chrome.runtime.getURL(""))) throw new Error("只接受插件自己的页面");
      await openTemuMenu();
      return { ok: true };
    }
    // 侧栏的「今天自动化」。
    if (type === "ops-auto-state") {
      if (sender.id !== chrome.runtime.id || !String(sender.url || "").startsWith(chrome.runtime.getURL(""))) throw new Error("只接受插件自己的页面");
      return { ok: true, data: await lastAutoRun() };
    }
    // 侧栏里点「看大图」。
    if (type === "ops-open-dashboard") {
      if (sender.id !== chrome.runtime.id || !String(sender.url || "").startsWith(chrome.runtime.getURL(""))) throw new Error("只接受插件自己的页面");
      await openDashboard(cleanText(message.tab));
      return { ok: true };
    }
    // 中控台右上角点「现在备份一份」。每天那份由 backup.js 的闹钟自己存。
    if (type === "ops-backup-now") {
      if (sender.id !== chrome.runtime.id || !String(sender.url || "").startsWith(chrome.runtime.getURL(""))) throw new Error("只接受插件自己的页面");
      await backups.backup(true);
      return { ok: true };
    }
    // 看板上点「更新数据」：开一个 Temu 商品流量页，页面好了插件自己接着同步。
    if (type === "ops-shop-sync") {
      if (sender.id !== chrome.runtime.id || !String(sender.url || "").startsWith(chrome.runtime.getURL(""))) throw new Error("只接受插件自己的页面");
      const tab = await chrome.tabs.create({ url: KukuTemuAdapter.flowPageUrl("") });
      await chrome.storage.local.set({ [PENDING_GO_KEY]: { tabId: tab.id, mode: "shop", at: Date.now() } });
      return { ok: true };
    }
    if (!tabId || !KukuTemuAdapter.temuSellerOrigin(sender.tab?.url || sender.url)) {
      throw new Error("请在 Temu 卖家后台页面使用");
    }
    // 不在对的页面：记下要做的事，把这个标签页跳过去；到了新页面插件自己接着做。
    if (type === "kuku-go") {
      const nextMode = ["pricing", "activity", "flow", "afterSales", "shop"].includes(message.mode) ? message.mode : "";
      const url = cleanText(message.url);
      if (!nextMode || !KukuTemuAdapter.temuSellerOrigin(url)) throw new Error("要打开的页面不对");
      await chrome.storage.local.set({ [PENDING_GO_KEY]: { tabId, mode: nextMode, at: Date.now() } });
      await chrome.tabs.update(tabId, { url });
      return { ok: true };
    }
    if (type === "kuku-take-pending") {
      const stored = (await chrome.storage.local.get(PENDING_GO_KEY))[PENDING_GO_KEY];
      if (!stored || stored.tabId !== tabId || Date.now() - Number(stored.at || 0) > 2 * 60 * 1000) return { ok: true, mode: "" };
      await chrome.storage.local.remove(PENDING_GO_KEY);
      return { ok: true, mode: stored.mode };
    }
    if (type === "kuku-auto-run") return handleAutoRun(tabId);
    if (type === "kuku-auto-status") return autoStatus(tabId);
    if (type === "kuku-auto-stop") { autoStopRequested = true; return { ok: true }; }
    if (type === "kuku-auto-ack") { await chrome.storage.local.remove(AUTO_KEY); return { ok: true }; }
    if (type === "kuku-count") return handleCount(tabId);
    if (type === "kuku-preview") return handlePreview(tabId, sender?.tab?.url);
    if (type === "kuku-submit") return handleSubmit(tabId, cleanText(message.previewFingerprint));
    if (type === "kuku-activity-preview") return handleActivityPreview(tabId);
    if (type === "kuku-flow-preview") return handleFlowPreview(tabId, sender?.tab?.url);
    if (type === "kuku-shop-sync") return handleShopSync(tabId, sender?.tab?.url);
    if (type === "kuku-after-sales-sync") return handleAfterSalesSync(tabId, sender?.tab?.url);
    if (type === "kuku-flow-submit") {
      const rowIds = Array.isArray(message.rowIds) ? message.rowIds.map(cleanText).filter(Boolean) : null;
      return handleFlowSubmit(tabId, cleanText(message.previewFingerprint), rowIds);
    }
    if (type === "kuku-activity-submit") {
      const keys = Array.isArray(message.activityKeys) ? message.activityKeys.map(cleanText).filter(Boolean) : [];
      return handleActivitySubmit(tabId, cleanText(message.previewFingerprint), keys);
    }
    throw new Error("不支持的操作");
  };
  // 读 Temu 和提交可能要好几分钟（大店上万条、还故意放慢防限流），Chrome 会把插件后台停掉，
  // 页面上就只剩一句“插件已更新，请刷新页面”。干这些活时隔 20 秒调一次插件接口，让后台别睡（和一键自动运营同一个办法）。
  const keepAlive = LONG_TASK_TYPES.has(type)
    ? setInterval(() => chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError), 20000)
    : null;
  run()
    .then(sendResponse, (error) => sendResponse(errorPayload(error)))
    .finally(() => { if (keepAlive) clearInterval(keepAlive); });
  return true;
});
