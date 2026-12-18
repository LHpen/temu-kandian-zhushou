// 在客户自己已登录的 Temu 卖家后台页面里读取待核价商品、提交核价结果。
// 不保存 Temu Cookie，也不往外发 Cookie；请求都在当前 Temu 页面里发出。
(function (root) {
  "use strict";

  function cleanText(value) {
    return String(value ?? "").replace(/\s+/g, " ").trim();
  }

  function money(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Number(number.toFixed(2)) : 0;
  }

  function temuSellerOrigin(value) {
    try {
      const url = new URL(String(value || ""));
      if (url.protocol !== "https:" || !/^agentseller(?:-[a-z0-9-]+)?\.temu\.com$/i.test(url.hostname)) return "";
      return url.origin;
    } catch {
      return "";
    }
  }

  function firstImageUrl(...values) {
    for (const value of values) {
      if (Array.isArray(value)) {
        const nested = firstImageUrl(...value);
        if (nested) return nested;
      } else if (value && typeof value === "object") {
        const nested = firstImageUrl(value.url, value.imageUrl, value.previewImageUrl, value.src);
        if (nested) return nested;
      } else if (typeof value === "string" && value.trim()) {
        return value.trim();
      }
    }
    return "";
  }

  // 一件商品可能发多个站点、各站点运费不同。先弄清 Temu 核价列表和半托价格明细里
  // 有没有站点信息、放在哪：只把前 3 件商品里名字带 site/country/region 的字段（截短）带回引擎，核价结果不变。
  function siteFieldProbe(value) {
    const found = [];
    const walk = (node, path, depth) => {
      if (!node || typeof node !== "object" || depth > 5 || found.length >= 40) return;
      const entries = Array.isArray(node) ? node.slice(0, 3).map((item, index) => [index, item]) : Object.entries(node);
      for (const [key, item] of entries) {
        const nextPath = path ? `${path}.${key}` : String(key);
        if (!Array.isArray(node) && /site|country|region/i.test(String(key))) {
          let text = "";
          try { text = JSON.stringify(item); } catch { text = String(item); }
          found.push(`${nextPath}=${String(text).slice(0, 160)}`);
        }
        walk(item, nextPath, depth + 1);
        if (found.length >= 40) return;
      }
    };
    walk(value, "", 0);
    return found;
  }

  function normalizeGoods(dataList) {
    const output = [];
    let probed = 0;
    for (const product of Array.isArray(dataList) ? dataList : []) {
      const probeStart = output.length;
      const rawInfo = product && product.productInfoList;
      const info = Array.isArray(rawInfo) ? rawInfo[0] || {} : rawInfo && typeof rawInfo === "object" ? rawInfo : {};
      const spuId = String(info.spuId || product.productId || product.spuId || info.productId || "");
      const productName = String(info.productName || product.productName || info.name || "");
      const skcList = product.skcList || info.skcList || [];
      const firstSkc = Array.isArray(skcList) ? skcList[0] || {} : {};
      const productImageUrl = firstImageUrl(
        info.productImageUrl,
        info.productImageUrlList,
        info.imageUrl,
        product.productImageUrl,
        product.productImageUrlList,
        product.imageUrl,
        firstSkc.previewImgUrlList,
        firstSkc.previewImgUrl,
      );
      for (const skc of Array.isArray(skcList) ? skcList : []) {
        const reviews = skc.supplierPriceReviewInfoList || skc.priceReviewInfoList || [];
        for (const review of Array.isArray(reviews) ? reviews : []) {
          const rawPriceOrderId = review.priceOrderId ?? "";
          const skuList = review.skuList || review.productSkuList || [];
          // 每张核价单只挂一个站点，带上站点，引擎按站点算头程运费。
          const reviewSites = (Array.isArray(review.siteList) && review.siteList.length ? review.siteList : (Array.isArray(product.siteInfoList) ? product.siteInfoList : []))
            .filter((site) => site && site.siteId != null);
          for (const sku of Array.isArray(skuList) ? skuList : []) {
            const rawSkuId = sku.skuId ?? sku.productSkuId ?? "";
            const rawSpec = sku.skuName || (Array.isArray(sku.productPropertyList)
              ? sku.productPropertyList.map((property) => `${property.name || ""}：${property.value || ""}`)
              : "");
            output.push({
              priceOrderId: String(rawPriceOrderId || ""),
              rawPriceOrderId,
              status: Number(review.status == null ? 3 : review.status),
              times: Number(review.times || 0),
              spuId,
              productName,
              imageUrl: firstImageUrl(
                sku.imageUrl,
                sku.previewImageUrl,
                sku.thumbnailUrl,
                skc.previewImgUrlList,
                skc.previewImgUrl,
                skc.previewImageUrlList,
                skc.previewImageUrl,
                productImageUrl,
              ),
              skuId: String(rawSkuId || ""),
              rawSkuId,
              skuCode: String(sku.skuCode || sku.extCode || sku.skuExtCode || ""),
              skuSpec: Array.isArray(rawSpec) ? rawSpec.join(" ") : String(rawSpec),
              supplierPrice: money(Number(sku.supplyPrice || review.supplyPrice || 0) / 100),
              suggestSupplyPrice: money(Number(sku.suggestSupplyPrice || review.suggestSupplyPrice || 0) / 100),
              ...(reviewSites.length ? {
                siteId: String(reviewSites[0].siteId),
                siteName: String(reviewSites[0].siteName || ""),
                ...(reviewSites.length > 1 ? { siteIds: reviewSites.map((site) => String(site.siteId)) } : {}),
              } : {}),
              ...(sku.__kukuPriceInfo ? { priceInfo: sku.__kukuPriceInfo } : {}),
            });
          }
        }
      }
      if (probed < 3 && output.length > probeStart) {
        probed += 1;
        output[probeStart].siteProbe = {
          productKeys: Object.keys(product || {}).slice(0, 60),
          product: siteFieldProbe(product),
          halfDetail: (Array.isArray(product.__kukuHalfDetailSiteProbe) ? product.__kukuHalfDetailSiteProbe : []).map((item) => ({
            keys: Object.keys(item || {}).slice(0, 60),
            skuKeys: Object.keys(item?.skuInfoList?.[0] || {}).slice(0, 60),
            sites: siteFieldProbe(item),
          })),
        };
      }
    }
    return output.filter((item) => item.priceOrderId && item.skuId && item.status === 1);
  }

  async function runInTemuPage(tabId, operation, payload) {
    const results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: "MAIN",
      func: temuPageRequest,
      args: [operation, payload || {}],
    });
    if (!results || !results[0]) throw new Error("Temu 页面没有返回结果");
    const result = results[0].result;
    if (result == null) throw new Error("Temu 页面没有返回核价数据，请刷新 Temu 卖家后台后重试");
    if (result.__kukuError) {
      throw Object.assign(new Error(result.__kukuError), {
        code: result.__kukuCode || "",
        retryAfterMs: Number(result.__kukuRetryAfterMs) || 0,
      });
    }
    return result;
  }

  async function temuPageRequest(operation, payload) {
    // 错误必须在页面里接住再带回：Chrome 不一定能把页面里抛出的错带回插件后台。
    try {
      return await run();
    } catch (error) {
      return {
        __kukuError: String(error && error.message || error || "Temu 请求失败"),
        __kukuCode: String(error && error.code || ""),
        __kukuRetryAfterMs: Number(error && error.retryAfterMs) || 0,
      };
    }

    async function run() {
    const currentOrigin = /^https:\/\/agentseller(?:-[a-z0-9-]+)?\.temu\.com$/i.test(location.origin)
      ? location.origin
      : "https://agentseller.temu.com";
    const FULL_QUERY_URL = `${currentOrigin}/api/kiana/mms/robin/searchForChainSupplier`;
    const HALF_QUERY_URL = `${currentOrigin}/api/kiana/mms/robin/searchForSemiSupplier`;
    const HALF_PRICE_DETAIL_URL = `${currentOrigin}/api/kiana/magnus/mms/price/bargain-no-bom/batch/info/query`;
    const FULL_SUBMIT_URL = `${currentOrigin}/api/kiana/mms/gmp/bg/magneto/api/price/re-price-review/click`;
    const HALF_SUBMIT_URL = `${currentOrigin}/api/kiana/magnus/mms/price/bargain-no-bom/batch`;
    // 报活动的接口。
    const ACTIVITY_LIST_URL = `${currentOrigin}/api/kiana/gamblers/marketing/enroll/activity/list`;
    const ACTIVITY_MATCH_URL = `${currentOrigin}/api/kiana/gamblers/marketing/enroll/scroll/match`;
    const ACTIVITY_HALF_MATCH_URL = `${currentOrigin}/api/kiana/gamblers/marketing/enroll/semi/scroll/match`;
    const ACTIVITY_SUBMIT_URL = `${currentOrigin}/api/kiana/gamblers/marketing/enroll/submit`;
    const ACTIVITY_HALF_SUBMIT_URL = `${currentOrigin}/api/kiana/gamblers/marketing/enroll/semi/submit`;
    // 流量加速的接口；流量列表要带页面的 Anti-Content 签名。
    const FLOW_LIST_URL = `${currentOrigin}/api/flow/analysis/list`;
    const FLOW_TIER_URL = `${currentOrigin}/api/kiana/marvel-mms/cyborg/increase/flow/queryIncreaseFlowPriceInfo`;
    const FLOW_SUBMIT_URL = `${currentOrigin}/api/kiana/marvel-mms/cyborg/increase/flow/submitIncreaseFlowPriceInfo`;
    // 一次读 / 开多个商品（Temu 商品流量页自己也是这样，一批 30 个）。
    const FLOW_BATCH_TIER_URL = `${currentOrigin}/api/kiana/marvel-mms/cyborg/increase/flow/batchQueryIncreaseFlowPriceInfo`;
    const FLOW_BATCH_SUBMIT_URL = `${currentOrigin}/api/kiana/marvel-mms/cyborg/increase/flow/batchSubmitIncreaseFlowPriceInfo`;
    const FLOW_BATCH_SIZE = 30;
    function readCurrentMallId() {
      for (const key of ["agentseller-mall-info-id", "db-MallId"]) {
        const value = String(localStorage.getItem(key) || "").trim();
        if (/^\d+$/.test(value)) return value;
      }
      return "";
    }
    const mallId = String((payload && payload.mallId) || readCurrentMallId() || "");
    const onLoginPage = /^https:\/\/[^/]+\/(?:auth|login)(?:[/?#]|$)/.test(String(location.href));

    if (operation === "mallId") {
      return { mallId, loggedIn: /^\d+$/.test(mallId) };
    }

    function currentStoreContext() {
      const hostname = String(location.hostname || "").toLowerCase();
      const identitySelector = [
        "[data-testid*='mall' i]",
        "[data-testid*='shop' i]",
        "[data-testid*='store' i]",
        "[class*='mall' i]",
        "[class*='shop' i]",
        "[class*='store' i]",
        "[aria-label*='店铺']",
        "[title*='店铺']",
      ].join(",");
      const identityElements = Array.from(document.querySelectorAll(identitySelector)).slice(0, 240);
      const visible = identityElements.filter((element) => {
        const rect = typeof element.getBoundingClientRect === "function"
          ? element.getBoundingClientRect()
          : { top: 0, width: 1, height: 1 };
        return rect.width > 0 && rect.height > 0 && rect.top > -80 && rect.top < 240;
      });
      const regionalSeller = /^agentseller-[a-z0-9-]+\.temu\.com$/.test(hostname);
      const blockedStoreText = /^(当前店铺|全部店铺|选择店铺|切换|切换店铺|店铺管理|店铺设置|店铺|全托管|半托管|全托|半托)$/;
      const blockedHeaderText = /^(Beta|NEW|HOT|服务市场|履约中心|学习|运营对接|规则中心|消息|客服|反馈|首页|全球|美国|欧区|商家中心|智能助手|课程&直播)$/i;
      const storeCandidates = [];
      const modeCandidates = [];
      for (const element of visible) {
        const identityHint = [element.className, element.id, element.getAttribute?.("data-testid")]
          .join(" ")
          .toLowerCase();
        const values = [element.getAttribute?.("title"), element.getAttribute?.("aria-label"), element.innerText];
        const modeText = values.map((value) => String(value || "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
        const hasHalfMode = /半托管|半托/.test(modeText);
        const hasFullMode = /全托管|全托/.test(modeText);
        const detectedMode = hasHalfMode === hasFullMode
          ? ""
          : hasHalfMode
            ? "half"
            : "full";
        if (detectedMode) {
          const rect = typeof element.getBoundingClientRect === "function"
            ? element.getBoundingClientRect()
            : { right: 0, top: 0 };
          let score = 1;
          if (/mall|shop|store/.test(identityHint)) score += 6;
          if (Number(rect.right || 0) > Number(globalThis.innerWidth || 0) * 0.6) score += 5;
          if (Number(rect.top || 0) < 110) score += 3;
          if (/^(?:半托管|半托|全托管|全托)$/.test(modeText)) score += 2;
          modeCandidates.push({ mode: detectedMode, score });
        }
        for (const value of values) {
          for (const line of String(value || "").split(/[\n|｜]+/)) {
            const text = line
              .replace(/\s+/g, " ")
              .replace(/(?:当前|切换)?店铺[:：]?/g, "")
              .replace(/(?:全托管|半托管|全托|半托)/g, "")
              .trim();
            if (!text || text.length > 48 || /^\d+$/.test(text) || blockedStoreText.test(text) || blockedHeaderText.test(text)) continue;
            if (/生命周期|订单|商品|营销|数据|客服|账户|设置|帮助|通知|下载/.test(text)) continue;
            const rect = typeof element.getBoundingClientRect === "function"
              ? element.getBoundingClientRect()
              : { right: 0, top: 0 };
            let score = 0;
            if (/mall|shop|store/.test(identityHint)) score += 4;
            if (Number(rect.right || 0) > Number(globalThis.innerWidth || 0) * 0.6) score += 4;
            if (element.parentElement?.querySelector?.("img")) score += 3;
            if (/店/.test(text)) score += 3;
            if (text.length <= 24) score += 2;
            storeCandidates.push({ text, score });
          }
        }
      }
      storeCandidates.sort((left, right) => right.score - left.score || left.text.length - right.text.length);
      modeCandidates.sort((left, right) => right.score - left.score);
      const pricingMode = modeCandidates[0]?.mode || (regionalSeller ? "half" : "full");
      // 顶栏“规则中心 … 店名 首页”这段最准（新版顶栏是“规则中心 店名 首页”），找不到再用打分结果。
      const headerText = String(document.body?.innerText || "").replace(/\s+/g, " ");
      const headerStore = (headerText.match(/履约中心\s+(?:\d+\+?\s*)?消息\s+(?:\d+\+?\s*)?(.+?)\s+首页/)
        || headerText.match(/规则中心\s+(?:(?:\d+\+?|消息|客服|反馈)\s+)*(.+?)\s+首页/))?.[1]?.trim();
      const storeName = headerStore && headerStore.length <= 80 ? headerStore : storeCandidates[0]?.text || "";
      return { mallId, storeName, pricingMode };
    }

    const pageContext = operation === "context" ? currentStoreContext() : null;
    const pricingMode = pageContext
      ? pageContext.pricingMode
      : (payload && payload.pricingMode === "full" ? "full" : "half");
    const queryUrl = pricingMode === "half" ? HALF_QUERY_URL : FULL_QUERY_URL;

    if (operation === "context") {
      return { ...pageContext, href: location.href, title: document.title, loggedIn: /^\d+$/.test(mallId) && !onLoginPage };
    }
    if (onLoginPage) throw new Error("Temu 跳到了登录验证页，请重新登录后再点一键核价");
    if (!/^\d+$/.test(mallId)) throw new Error("没有读取到店铺 MallID，请先登录 Temu 卖家后台并刷新页面");

    async function fetchWithTimeout(url, options, timeoutMs, message) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
      try {
        return await fetch(url, { ...options, signal: controller.signal });
      } catch (error) {
        if (error && error.name === "AbortError") throw new Error(message);
        throw error;
      } finally {
        clearTimeout(timeoutId);
      }
    }

    // 流量列表的签名：先用页面自己查询时带的；没有就借页面里的签名函数现算（旧插件同样做法）。
    let signerTried = false;
    // 找页面自己的签名函数：Temu 各页面的打包全局名不一样，挨个试。
    function findPageSigner(state) {
      if (state.sign || signerTried) return state.sign;
      signerTried = true;
      const names = Object.keys(globalThis).filter((name) => /^(chunkLoadingGlobal|webpackChunk)/.test(name) && globalThis[name]?.push);
      for (const name of names) {
        try {
          let pageRequire;
          globalThis[name].push([[`kuku-sign-${Date.now()}`], {}, (require) => { pageRequire = require; }]);
          const signer = pageRequire?.(67460)?.xy;
          if (typeof signer === "function") { state.sign = signer; break; }
        } catch (_) {}
      }
      return state.sign;
    }

    async function pageSignature(preferListAnti) {
      const state = globalThis.__kukuFlowQueryV1;
      if (!state) return "";
      const signer = findPageSigner(state);
      if (signer) {
        try {
          const value = await signer();
          if (value) return String(value);
        } catch (_) {}
      }
      return String((preferListAnti && state.antiContent) || state.lastAnti || state.antiContent || "");
    }

    const flowSignature = () => pageSignature(true);

    async function post(url, body) {
      const isSubmission = [FULL_SUBMIT_URL, HALF_SUBMIT_URL, ACTIVITY_SUBMIT_URL, ACTIVITY_HALF_SUBMIT_URL, FLOW_SUBMIT_URL, FLOW_BATCH_SUBMIT_URL].includes(url);
      const isFlowRequest = [FLOW_LIST_URL, FLOW_TIER_URL, FLOW_SUBMIT_URL, FLOW_BATCH_TIER_URL, FLOW_BATCH_SUBMIT_URL].includes(url);
      // 每次提交和回查前都核对店铺，防止客户中途在 Temu 切了店。
      if ((isSubmission || isFlowRequest || operation === "checkSubmission") && readCurrentMallId() !== mallId) {
        throw Object.assign(new Error("Temu 页面已经换了店铺，已停止，请重新点“一键核价”"), { code: "MALL_CHANGED" });
      }
      const antiContent = url === FLOW_LIST_URL ? await flowSignature() : await pageSignature(false);
      let json;
      try {
        const response = await fetchWithTimeout(url, {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            Mallid: mallId,
            ...(antiContent ? { "Anti-Content": antiContent } : {}),
            ...(url === FLOW_LIST_URL ? { "X-Kuku-Flow-Read": "1" } : {}),
          },
          body: JSON.stringify(body),
        }, isSubmission ? 60000 : url === FLOW_LIST_URL ? 45000 : 15000, isSubmission ? "等待超时" : "读取 Temu 数据超时，请检查网络后重试");
        if (!response.ok) {
          const httpError = new Error(response.status === 403
            ? "Temu 拒绝了这次请求（HTTP 403），可能是页面不对或登录过期，请刷新页面后再试"
            : `Temu 接口 HTTP ${response.status}`);
          if (response.status === 429) {
            httpError.code = "RATE_LIMITED";
            const seconds = Number(response.headers.get("Retry-After"));
            httpError.retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
            httpError.message = "Temu 说请求太频繁了，等一两分钟再试";
          }
          throw httpError;
        }
        json = await response.json();
      } catch (error) {
        // 提交请求发出去后出任何错，都不知道 Temu 收没收到，绝不能自动重提。
        // 例外：Temu 明确回 HTTP 429（请求太频繁），这次没收下，可以等一会儿再发（只有 429 才重发）。
        if (isSubmission && error && error.code === "RATE_LIMITED") {
          error.message = "Temu 说请求太频繁，这批没收下";
          throw error;
        }
        if (isSubmission) {
          const what = url === ACTIVITY_SUBMIT_URL || url === ACTIVITY_HALF_SUBMIT_URL ? "报名" : [FLOW_SUBMIT_URL, FLOW_BATCH_SUBMIT_URL].includes(url) ? "流量加速" : "核价";
          throw Object.assign(new Error(`Temu 没确认这次${what}有没有生效（${String(error && error.message || error)}），先别重复提交`), { code: "SUBMIT_UNVERIFIED" });
        }
        throw error;
      }
      // 有调价单、没有可加速的 SKU：这个商品现在开不了，不算出错。
      if (url === FLOW_TIER_URL && json.success === false && /调价单|暂无可进行流量加速的\s*SKU/i.test(String(json.errorMsg || ""))) {
        return { ...json, result: { skcList: [], unavailableReason: String(json.errorMsg) } };
      }
      if (json.errorCode !== 1000000 || json.success !== true) {
        const message = json.errorMsg || json.message || json.errorMessage || "Temu 没有明确确认成功";
        const rejection = new Error(message);
        if (/操作过快|请求过于频繁|请求次数太多|限流|too.*(?:frequent|fast)|rate.?limit/i.test(message)) {
          rejection.code = "RATE_LIMITED";
          rejection.message = "Temu 说请求太频繁了，等一两分钟再试";
        } else if (isSubmission) {
          // Temu 明确回了“不行”：这批确定没成功，可以记失败。
          rejection.code = "REJECTED";
        }
        throw rejection;
      }
      return json;
    }

    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const randomBetween = (min, max) => min + Math.floor(Math.random() * (max - min));
    // 核价读数据被 Temu 限流时，随机等几秒接着读，不整次报错。
    const RATE_LIMIT_WAITS = 6;

    async function withRetry(task, retries, options = {}) {
      let lastError;
      let rateLimitWaits = 0;
      for (let attempt = 1; attempt <= retries; attempt += 1) {
        try {
          return await task();
        } catch (error) {
          lastError = error;
          if (options.waitOnRateLimit && error && error.code === "RATE_LIMITED" && rateLimitWaits < RATE_LIMIT_WAITS) {
            rateLimitWaits += 1;
            attempt -= 1;
            await sleep(Math.max(randomBetween(3000, 8000), Math.min(Number(error.retryAfterMs) || 0, 30000)));
            continue;
          }
          // 店铺变了、被限流（等过几次还不行）、提交没确认：重试只会更糟，直接停。
          if (["MALL_CHANGED", "RATE_LIMITED", "SUBMIT_UNVERIFIED"].includes(error && error.code)) throw error;
          if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 700 + attempt * 400 + Math.floor(Math.random() * 400)));
        }
      }
      throw lastError;
    }

    async function mapLimit(values, limit, worker) {
      const output = new Array(values.length);
      let cursor = 0;
      async function run() {
        while (cursor < values.length) {
          const index = cursor;
          cursor += 1;
          output[index] = await worker(values[index], index);
        }
      }
      await Promise.all(Array.from({ length: Math.min(limit, values.length) }, () => run()));
      return output;
    }

    // 分批读：一批几个同时发，批与批之间随机停一会儿。
    async function inBatches(values, size, worker, pauseRange) {
      const output = [];
      for (let start = 0; start < values.length; start += size) {
        if (start) await sleep(randomBetween(pauseRange[0], pauseRange[1]));
        const chunk = values.slice(start, start + size);
        output.push(...await Promise.all(chunk.map((value, index) => worker(value, start + index))));
      }
      return output;
    }
    const readRetry = (task) => withRetry(task, 3, { waitOnRateLimit: true });

    function pendingPriceReviews(dataList) {
      const reviews = [];
      for (const product of Array.isArray(dataList) ? dataList : []) {
        const rawInfo = product && product.productInfoList;
        const info = rawInfo && !Array.isArray(rawInfo) ? rawInfo : {};
        const skcList = product.skcList || info.skcList || [];
        for (const skc of Array.isArray(skcList) ? skcList : []) {
          const reviewList = skc.supplierPriceReviewInfoList || skc.priceReviewInfoList || [];
          for (const review of Array.isArray(reviewList) ? reviewList : []) {
            if (Number(review.status) === 1 && review.priceOrderId != null) reviews.push(review);
          }
        }
      }
      return reviews;
    }

    function applyHalfPriceDetails(reviews, detailItems) {
      const detailsByOrderId = new Map((Array.isArray(detailItems) ? detailItems : [])
        .filter((item) => item && (item.id != null || item.priceOrderId != null))
        .map((item) => [String(item.id ?? item.priceOrderId), item]));
      const missingOrderIds = [];
      for (const review of reviews) {
        const orderId = String(review.priceOrderId || "");
        const detail = detailsByOrderId.get(orderId);
        const usableDetails = (detail && Array.isArray(detail.skuInfoList) ? detail.skuInfoList : []).filter((item) => Number(item?.priceBeforeExchange) > 0 && Number(item?.suggestSupplyPrice) > 0);
        if (!usableDetails.length) {
          missingOrderIds.push(orderId);
          continue;
        }
        const detailsBySkuId = new Map(usableDetails
          .filter((item) => item.productSkuId != null || item.skuId != null)
          .map((item) => [String(item.productSkuId ?? item.skuId), item]));
        const skuList = review.productSkuList || review.skuList || [];
        for (const sku of Array.isArray(skuList) ? skuList : []) {
          const detailSku = detailsBySkuId.get(String(sku.skuId || sku.productSkuId || "")) || usableDetails[0];
          sku.supplyPrice = detailSku.priceBeforeExchange;
          sku.suggestSupplyPrice = detailSku.suggestSupplyPrice;
          // 币种和人民币价原样带回，引擎确认各站点币种后再决定怎么比价。
          sku.__kukuPriceInfo = {
            currency: detailSku.priceCurrency ?? detail.priceCurrency ?? null,
            suggestCurrency: detailSku.suggestPriceCurrency ?? detail.suggestPriceCurrency ?? null,
            supplyPriceCNY: detailSku.supplyPriceCNY ?? null,
            ratio: detailSku.ratio ?? detail.ratio ?? null,
          };
        }
        review.supplyPrice = usableDetails[0].priceBeforeExchange;
        review.suggestSupplyPrice = usableDetails[0].suggestSupplyPrice;
        if (!Array.isArray(review.siteList) || !review.siteList.length) review.siteList = detail.semiHostedBindSiteList || [];
      }
      return missingOrderIds;
    }

    // 大店几千张核价单里偶尔有一两张 Temu 没给价格明细（多半是刚被处理掉），原来一张缺就整单停掉。
    // 现在缺的再读一次；还缺就把这几张从这次核价里拿掉（不报价，下次再核），缺得多才停。
    function dropPriceReviews(dataList, orderIds) {
      const drop = new Set(orderIds.map(String));
      for (const product of Array.isArray(dataList) ? dataList : []) {
        const rawInfo = product && product.productInfoList;
        const info = rawInfo && !Array.isArray(rawInfo) ? rawInfo : {};
        const skcList = product.skcList || info.skcList || [];
        for (const skc of Array.isArray(skcList) ? skcList : []) {
          for (const key of ["supplierPriceReviewInfoList", "priceReviewInfoList"]) {
            if (Array.isArray(skc[key])) skc[key] = skc[key].filter((review) => !drop.has(String(review?.priceOrderId ?? "")));
          }
        }
      }
    }

    async function enrichHalfPrices(dataList) {
      const orderIds = [...new Set(pendingPriceReviews(dataList).map((review) => String(review.priceOrderId)))];
      if (!orderIds.length) return dataList;
      const batches = [];
      for (let index = 0; index < orderIds.length; index += 200) batches.push(orderIds.slice(index, index + 200));
      const responses = await inBatches(batches, 2, (batchOrderIds) => readRetry(() => post(HALF_PRICE_DETAIL_URL, { orderIds: batchOrderIds })), [1500, 3500]);
      const details = responses.flatMap((response) => response?.result?.priceReviewItemList || []);
      // 这段跑在 Temu 页面里，用不到外面的函数：只挂前 2 条明细的原样（SKU 只留 1 个），回到插件里再挑站点字段。
      const detailProbe = details.slice(0, 2).map((item) => ({ ...item, skuInfoList: Array.isArray(item?.skuInfoList) ? item.skuInfoList.slice(0, 1) : item?.skuInfoList }));
      for (const product of dataList.slice(0, 3)) if (product && typeof product === "object") product.__kukuHalfDetailSiteProbe = detailProbe;
      let missing = applyHalfPriceDetails(pendingPriceReviews(dataList), details);
      if (missing.length) {
        await sleep(randomBetween(1500, 3500));
        const again = [];
        for (let index = 0; index < missing.length; index += 200) {
          const response = await readRetry(() => post(HALF_PRICE_DETAIL_URL, { orderIds: missing.slice(index, index + 200) }));
          again.push(...(response?.result?.priceReviewItemList || []));
        }
        const still = new Set(missing);
        missing = applyHalfPriceDetails(pendingPriceReviews(dataList).filter((review) => still.has(String(review.priceOrderId || ""))), again);
      }
      if (missing.length > Math.max(20, Math.ceil(orderIds.length * 0.01))) {
        throw new Error(`半托价格明细缺失 ${missing.length} 张核价单，已停止预览以防误报价`);
      }
      if (missing.length) dropPriceReviews(dataList, missing);
      return dataList;
    }

    async function queryAll(filters) {
      const first = await readRetry(() => post(queryUrl, { pageSize: 1, pageNum: 1, supplierTodoTypeList: [], ...filters }));
      const remoteTotal = Number(first.result?.total) || 0;
      const total = Math.min(remoteTotal, 5000);
      if (!total) return { total: 0, capped: false, dataList: [] };
      const pageSize = 50;
      const pages = Array.from({ length: Math.ceil(total / pageSize) }, (_, index) => index + 1);
      // 原来 8 个一起连着翻，商品多的店一下子就被限流；改成 10 页一批、批间停 2.5～5.5 秒。
      const responses = await inBatches(pages, 10, (pageNum) => readRetry(() => post(queryUrl, {
        pageNum,
        pageSize,
        supplierTodoTypeList: [],
        ...filters,
      })), [2500, 5500]);
      const dataList = responses.flatMap((response) => response?.result?.dataList || []);
      if (pricingMode === "half") await enrichHalfPrices(dataList);
      return { total, capped: remoteTotal > 5000, dataList };
    }

    function submissionReviewStates(dataList, orderIds) {
      const wanted = new Set((orderIds || []).map(String));
      const returnedSpuIds = new Set();
      const orderStates = [];
      for (const product of Array.isArray(dataList) ? dataList : []) {
        const rawInfo = product && product.productInfoList;
        const info = rawInfo && !Array.isArray(rawInfo) ? rawInfo : {};
        const spuId = String(info.spuId || product.productId || product.spuId || "");
        if (spuId) returnedSpuIds.add(spuId);
        const skcList = product.skcList || info.skcList || [];
        for (const skc of Array.isArray(skcList) ? skcList : []) {
          const reviewList = skc.supplierPriceReviewInfoList || skc.priceReviewInfoList || [];
          for (const review of Array.isArray(reviewList) ? reviewList : []) {
            const priceOrderId = String(review.priceOrderId || "");
            if (!wanted.has(priceOrderId)) continue;
            orderStates.push({ priceOrderId, spuId, status: Number(review.status == null ? 3 : review.status), times: Number(review.times || 0) });
          }
        }
      }
      return { returnedSpuIds: [...returnedSpuIds], orderStates };
    }

    if (operation === "count") {
      const filters = {
        priceReviewStatusList: pricingMode === "full" ? [1, 0] : [1],
        secondarySelectStatusList: [7],
      };
      const first = await readRetry(() => post(queryUrl, { pageSize: 1, pageNum: 1, supplierTodoTypeList: [], ...filters }));
      return { total: Number(first.result?.total) || 0 };
    }
    if (operation === "queryInitial") {
      const filters = {
        priceReviewStatusList: pricingMode === "full" ? [1, 0] : [1],
        secondarySelectStatusList: [7],
      };
      const spuIds = Array.isArray(payload.spuIds) ? payload.spuIds.map(String).filter(Boolean) : [];
      if (spuIds.length) filters.productSpuIdList = spuIds.slice(0, 50);
      return queryAll(filters);
    }
    if (operation === "submit") {
      const body = payload.body || {};
      if (pricingMode === "half") {
        if (!Array.isArray(body.itemRequests)) throw new Error("半托核价提交参数不完整");
        return post(HALF_SUBMIT_URL, body);
      }
      if (!Array.isArray(body.items) || !Array.isArray(body.rejectOrderIdList)) throw new Error("全托核价提交参数不完整");
      return post(FULL_SUBMIT_URL, body);
    }
    if (operation === "checkSubmission") {
      const spuIds = [...new Set((payload.spuIds || []).map(String).filter(Boolean))];
      const orderIds = [...new Set((payload.orderIds || []).map(String).filter(Boolean))];
      if (!spuIds.length || !orderIds.length) throw new Error("缺少提交结果回查参数");
      const responses = await inBatches(Array.from({ length: Math.ceil(spuIds.length / 50) }, (_, index) => spuIds.slice(index * 50, index * 50 + 50)), 2, (productSpuIdList) => readRetry(() => post(queryUrl, { pageNum: 1, pageSize: 50, productSpuIdList })), [1000, 2000]);
      return submissionReviewStates(responses.flatMap((response) => response?.result?.dataList || []), orderIds);
    }
    if (operation === "activityList") {
      // 报活动在全球站的营销活动页上做；在美国站（agentseller-us）等页面上调这些接口，Temu 回 403。
      if (location.hostname !== "agentseller.temu.com" || !/^\/activity\//.test(location.pathname)) {
        throw Object.assign(new Error("请先打开 Temu 的「营销活动」页面，再点报活动"), { code: "ACTIVITY_PAGE_REQUIRED" });
      }
      return post(ACTIVITY_LIST_URL, { needCanEnrollCnt: true, needSessionItem: true });
    }
    if (operation === "activityMatch") {
      const activityType = Number(payload.activityType);
      if (!Number.isFinite(activityType)) throw new Error("缺少活动类型");
      const body = { rowCount: 50, addSite: true, activityType };
      if (payload.activityThematicId != null && payload.activityThematicId !== "") body.activityThematicId = Number(payload.activityThematicId);
      if (payload.searchScrollContext != null) body.searchScrollContext = payload.searchScrollContext;
      const response = await withRetry(() => post(pricingMode === "half" ? ACTIVITY_HALF_MATCH_URL : ACTIVITY_MATCH_URL, body), 3);
      const result = response.result || {};
      const hasMore = Boolean(result.hasMore && Number(result.stillCount || 0) > 0);
      if (hasMore && !result.searchScrollContext) throw new Error("Temu 活动商品分页信息缺失，已停止读取以防漏报");
      return { matchList: Array.isArray(result.matchList) ? result.matchList : [], hasMore, searchScrollContext: result.searchScrollContext };
    }
    if (operation === "activitySubmit") {
      const body = payload.body || {};
      if (!Number.isFinite(Number(body.activityType))) throw new Error("缺少活动类型");
      if (!Array.isArray(body.productList) || !body.productList.length) throw new Error("没有要报名的商品");
      if (body.productList.length > 100) throw new Error("一次最多报 100 个商品");
      // 报名请求只发一次：发出去后出任何错都不知道 Temu 收没收到，不能自动重发。
      return post(pricingMode === "half" ? ACTIVITY_HALF_SUBMIT_URL : ACTIVITY_SUBMIT_URL, body);
    }
    if (operation === "flowList") {
      if (!/^\/main\/flux-analysis\/?$/.test(location.pathname)) {
        throw Object.assign(new Error("请先打开 Temu 的「商品流量」页面，等列表出来后再点流量加速"), { code: "FLOW_PAGE_REQUIRED" });
      }
      const pageNumber = Math.trunc(Number(payload.pageNumber || 1));
      if (!(pageNumber > 0)) throw new Error("读取流量列表的页码无效");
      // 刚打开页面时 Temu 自己的列表还没查完、签名还没记下：最多等 10 秒。
      for (let waited = 0; waited < 10000 && !globalThis.__kukuFlowQueryV1?.antiContent; waited += 500) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const response = await withRetry(() => post(FLOW_LIST_URL, { pageSize: 100, pageNumber, timeDimension: 1 }), 3);
      const result = response.result || {};
      if (!Array.isArray(result.pageItems)) throw new Error("Temu 返回的流量列表不完整，已停止");
      return {
        total: Number(result.total) || 0,
        size: result.pageItems.length,
        rows: result.pageItems
          .filter((item) => item && /^\d+$/.test(String(item.productId ?? "")) && /^\d+$/.test(String(item.siteId ?? "")))
          .map((item) => ({
            productId: String(item.productId),
            siteId: String(item.siteId),
            siteName: String(item.siteName || ""),
            goodsName: String(item.goodsName || item.productName || "").slice(0, 200),
            imageUrl: String(item.mainImageUrl || item.goodsImageUrl || ""),
            flowGrowStatus: item.flowGrowStatus,
            listedAt: item.firstBindSiteTime,
          })),
      };
    }
    // 店铺数据：一次取全（分页时零流量商品排序不稳，页和页会重叠、漏读）。
    if (operation === "shopTraffic") {
      if (!/^\/main\/flux-analysis\/?$/.test(location.pathname)) {
        throw Object.assign(new Error("请先打开 Temu 的「商品流量」页面"), { code: "FLOW_PAGE_REQUIRED" });
      }
      for (let waited = 0; waited < 10000 && !globalThis.__kukuFlowQueryV1?.antiContent; waited += 500) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const timeDimension = [0, 1, 4, 5].includes(Number(payload.timeDimension)) ? Number(payload.timeDimension) : 4; // 0 今天实时，1 近 1 天，4 近 7 天，5 近 30 天
      let pageSize = 2000;
      let result = {};
      for (let attempt = 0; attempt < 3; attempt += 1) {
        result = (await withRetry(() => post(FLOW_LIST_URL, { pageNumber: 1, pageSize, timeDimension }), 3)).result || {};
        if (!Array.isArray(result.pageItems)) throw new Error("Temu 返回的商品流量不完整，已停止");
        const total = Number(result.total) || 0;
        if (result.pageItems.length >= total || pageSize >= 20000) break;
        pageSize = Math.min(20000, Math.max(total, pageSize));
        await new Promise((resolve) => setTimeout(resolve, 3000));
      }
      const unique = new Map();
      for (const item of result.pageItems) {
        if (!/^\d+$/.test(String(item?.productId ?? "")) || !/^\d+$/.test(String(item?.siteId ?? ""))) continue;
        unique.set(`${item.productId}:${item.siteId}`, item);
      }
      const all = [...unique.values()];
      // pt 是这条数据算到哪一天：前一天的数上午才出，没出之前「昨天」拿到的是前天的。
      const day = all.map((item) => String(item.pt || "")).filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)).sort().pop() || "";
      // 看单独一天时，停在更早日期的商品不是这一天的数，不能混进来。
      const items = timeDimension === 1 ? all.filter((item) => !item.pt || !day || String(item.pt) === day) : all;
      return {
        total: Number(result.total) || all.length,
        day,
        rows: items.map((item) => ({
          productId: String(item.productId),
          siteId: String(item.siteId),
          siteName: String(item.siteName || ""),
          name: String(item.productName || item.goodsName || "").slice(0, 200),
          imageUrl: String(item.mainImageUrl || ""),
          exposure: item.impressionCount,
          clicks: item.clickCount,
          carts: item.cartCrtUserNum,
          orders: item.orderPayOrderNum,
          pieces: item.orderPayGoodsNum,
          expRel: item.impressionCountLinkRelative ?? null,
          onSale: item.siteStatus == null || Number(item.siteStatus) === 1,
          limited: Number(item.flowLimitStatus) > 0,
          listedAt: item.firstBindSiteTime,
        })),
      };
    }
    function flowTierRow(item, result) {
      const fen = (value) => {
        const number = Number(value);
        return Number.isFinite(number) && number > 0 ? Math.round(number) / 100 : 0;
      };
      const skus = (Array.isArray(result && result.skcList) ? result.skcList : [])
        .flatMap((skc) => (Array.isArray(skc && skc.skuList) ? skc.skuList : []).map((sku) => ({ skc, sku })));
      return {
        productId: String(item.productId),
        siteId: String(item.siteId),
        unavailableReason: String(result && result.unavailableReason || ""),
        skus: skus.map(({ skc, sku }) => ({
          skuId: String(sku.skuId ?? sku.productSkuId ?? ""),
          extCode: String(sku.extCode || sku.skuExtCode || skc.extCode || ""),
          current: fen(sku.supplierPrice),
          tiers: { 1: fen(sku.ordinaryFlowSupplierPrice), 2: fen(sku.premiumFlowSupplierPrice), 3: fen(sku.superFlowSupplierPrice) },
        })),
      };
    }
    // 读档位价：先用批量接口一次读（最多 30 个）；批量接口回的东西看不懂时，退回一个一个读。
    async function readTierRows(items) {
      let batch;
      try {
        batch = await withRetry(() => post(FLOW_BATCH_TIER_URL, { productList: items.map((item) => ({ productId: item.productId, siteId: item.siteId })) }), 3);
      } catch (error) {
        if (["RATE_LIMITED", "MALL_CHANGED"].includes(error && error.code)) throw error;
        batch = null;
      }
      const result = batch && batch.result;
      if (result && (Array.isArray(result.canSubmitProductList) || Array.isArray(result.canNotSubmitProductList))) {
        const key = (row) => `${String(row && row.productId)}:${String(row && row.siteId)}`;
        const canSubmit = new Map((result.canSubmitProductList || []).map((row) => [key(row), row]));
        const canNot = new Map((result.canNotSubmitProductList || []).filter((row) => row && typeof row === "object").map((row) => [key(row), row]));
        return items.map((item) => {
          const ok = canSubmit.get(key(item));
          if (ok) return flowTierRow(item, ok);
          const no = canNot.get(key(item));
          return flowTierRow(item, { skcList: [], unavailableReason: String(no && no.canNotSubmitReason || (no ? "Temu 说这个商品现在开不了" : "Temu 没返回这个商品的档位价")) });
        });
      }
      return mapLimit(items, 3, async (item) => {
        const response = await withRetry(() => post(FLOW_TIER_URL, { productId: item.productId, siteId: item.siteId }), 3);
        return flowTierRow(item, response.result);
      });
    }

    function floorBlockReason(item, latest) {
      const level = Math.trunc(Number(item.level));
      const floors = item.skuFloorsFen && typeof item.skuFloorsFen === "object" ? item.skuFloorsFen : {};
      const floorValues = Object.values(floors).map(Number).filter((value) => value > 0);
      if (![1, 2, 3].includes(level) || !floorValues.length) return "缺少档位或保底价，没开";
      if (latest.unavailableReason) return latest.unavailableReason;
      if (!latest.skus.length) return "开之前没读到档位价，没开";
      const maxFloor = Math.max(...floorValues);
      for (const sku of latest.skus) {
        const tierFen = Math.round(Number(sku.tiers[level] || 0) * 100);
        const floor = Number(floors[sku.skuId]) || maxFloor;
        if (!tierFen) return "开之前有 SKU 没有这个档位价，没开";
        if (tierFen < floor) return `开之前档位价变成 ¥${(tierFen / 100).toFixed(2)}，低于保底价 ¥${(floor / 100).toFixed(2)}，没开`;
      }
      return "";
    }

    if (operation === "flowTiers") {
      const items = Array.isArray(payload.items) ? payload.items : [];
      if (items.length > FLOW_BATCH_SIZE) throw new Error(`每批最多读 ${FLOW_BATCH_SIZE} 个商品的档位价`);
      return { rows: await readTierRows(items) };
    }
    if (operation === "flowSubmitBatch") {
      const items = Array.isArray(payload.items) ? payload.items : [];
      if (!items.length) return { rows: [] };
      if (items.length > FLOW_BATCH_SIZE) throw new Error(`每批最多开 ${FLOW_BATCH_SIZE} 个商品`);
      if (new Set(items.map((item) => String(item.productId))).size !== items.length) throw new Error("同一批里商品重复，已停止");
      // 开之前再读一次档位价：Temu 可能刚调过价，低于保底价就不开。
      const latestRows = await readTierRows(items);
      const rows = [];
      const ready = [];
      items.forEach((item, index) => {
        const reason = floorBlockReason(item, latestRows[index]);
        if (reason) rows.push({ rowId: item.rowId, status: "blocked", error: reason });
        else ready.push(item);
      });
      if (!ready.length) return { rows };
      let response;
      try {
        // 开启请求只发一次：发出去后出任何错都不知道 Temu 开没开，不能自动重发（429 除外，见 post）。
        response = await post(FLOW_BATCH_SUBMIT_URL, { productList: ready.map((item) => item.body || {}) });
      } catch (error) {
        if (error && error.code === "RATE_LIMITED") throw error;
        const message = String(error && error.message || "Temu 没确认开启");
        const status = error && error.code === "REJECTED" ? "failed" : "unverified";
        for (const item of ready) rows.push({ rowId: item.rowId, status, error: message });
        return { rows, stopReason: status === "unverified" ? message : "" };
      }
      const result = response.result || {};
      const successIds = new Set((result.successProductIdList || []).map(String));
      const failReasons = new Map((result.failProductList || []).filter((row) => row && typeof row === "object").map((row) => [String(row.productId), String(row.failReason || "Temu 没开成")]));
      for (const item of ready) {
        const id = String(item.productId);
        if (successIds.has(id)) rows.push({ rowId: item.rowId, status: "success" });
        else if (failReasons.has(id)) rows.push({ rowId: item.rowId, status: "failed", error: failReasons.get(id) });
        else rows.push({ rowId: item.rowId, status: "unverified", error: "Temu 没说这个商品开没开，先别重复开" });
      }
      return { rows };
    }
    throw new Error(`不支持的 Temu 操作：${operation}`);
    }
  }

  function verificationFor(decisions, checkResult) {
    const returnedSpuIds = new Set((checkResult?.returnedSpuIds || []).map(String));
    const statesById = new Map((checkResult?.orderStates || []).map((state) => [String(state.priceOrderId || ""), state]));
    const appliedIds = [];
    const pendingIds = [];
    const unknownIds = [];
    for (const decision of decisions) {
      const id = String(decision.priceOrderId || "");
      const state = statesById.get(id);
      if (state) {
        const applied = Number(state.status) !== 1 || Number(state.times || 0) > Number(decision.officialTimes || 0);
        (applied ? appliedIds : pendingIds).push(id);
      } else if (returnedSpuIds.has(String(decision.spuId || ""))) {
        appliedIds.push(id);
      } else {
        unknownIds.push(id);
      }
    }
    return { verified: !pendingIds.length && !unknownIds.length, appliedIds, pendingIds, unknownIds };
  }

  function submissionBatches(decisions, pricingMode) {
    const batches = [];
    const orderPayload = (decision, supplierResult) => ({
        priceOrderId: decision.rawPriceOrderId ?? decision.priceOrderId,
        supplierResult,
        bargainReasonList: [],
        items: (decision.skuPrices || []).map((sku) => ({ productSkuId: sku.rawSkuId ?? sku.skuId, price: Math.round(Number(sku.price) * 100) })),
      });
    for (const action of ["agree", "reprice", "reject"]) {
      const matching = decisions.filter((decision) => decision.action === action);
      for (let index = 0; index < matching.length; index += 200) {
        const group = matching.slice(index, index + 200);
        let body;
        if (action === "reject") {
          body = pricingMode === "half"
            ? {
                itemRequests: group.map((decision) => ({
                  priceOrderId: decision.rawPriceOrderId ?? decision.priceOrderId,
                  supplierResult: 3,
                  items: (decision.skuPrices || []).map((sku) => ({ productSkuId: sku.rawSkuId ?? sku.skuId })),
                })),
              }
            : { items: [], rejectOrderIdList: group.map((decision) => decision.rawPriceOrderId ?? decision.priceOrderId) };
        } else {
          const supplierResult = pricingMode === "half" ? 2 : action === "agree" ? 1 : 2;
          body = pricingMode === "half"
            ? { itemRequests: group.map((decision) => orderPayload(decision, supplierResult)) }
            : { items: group.map((decision) => orderPayload(decision, supplierResult)), rejectOrderIdList: [] };
        }
        batches.push({ action, decisions: group, body });
      }
    }
    return batches;
  }

  async function readContext(tabId) {
    const context = await runInTemuPage(tabId, "context", {});
    if (!context.loggedIn) throw new Error("请先登录 Temu 卖家后台并刷新页面");
    return context;
  }

  // 先按页面识别的全托/半托读，读到 0 再只读复核另一种，避免页面标记认错。
  // 卖家中心首页上常常看不出全托还是半托，猜错时 Temu 直接回“mall type does not match”，这时换另一种再读。
  async function withDetectedMode(tabId, operation, extra = {}) {
    const context = await readContext(tabId);
    let pricingMode = context.pricingMode === "full" ? "full" : "half";
    let result;
    try {
      result = await runInTemuPage(tabId, operation, { mallId: context.mallId, pricingMode, ...extra });
    } catch (error) {
      if (!/mall type does not match|店铺类型不匹配/i.test(String(error?.message || ""))) throw error;
      pricingMode = pricingMode === "full" ? "half" : "full";
      result = await runInTemuPage(tabId, operation, { mallId: context.mallId, pricingMode, ...extra });
      return { context, pricingMode, result };
    }
    if (Number(result?.total || 0) === 0) {
      const alternativeMode = pricingMode === "full" ? "half" : "full";
      try {
        const alternative = await runInTemuPage(tabId, operation, { mallId: context.mallId, pricingMode: alternativeMode, ...extra });
        if (Number(alternative?.total || 0) > 0) {
          pricingMode = alternativeMode;
          result = alternative;
        }
      } catch {}
    }
    return { context, pricingMode, result };
  }

  async function countPending(tabId) {
    const { context, pricingMode, result } = await withDetectedMode(tabId, "count");
    return { mallId: context.mallId, pricingMode, total: Number(result?.total || 0) };
  }

  async function readPending(tabId) {
    const { context, pricingMode, result } = await withDetectedMode(tabId, "queryInitial");
    return {
      mallId: context.mallId,
      storeName: cleanText(context.storeName).slice(0, 80),
      pricingMode,
      total: result.total || 0,
      capped: Boolean(result.capped),
      items: normalizeGoods(result.dataList),
    };
  }

  async function submitPlan(tabId, plan) {
    const mallId = cleanText(plan.mallId);
    const pricingMode = plan.pricingMode === "full" ? "full" : "half";
    const context = await readContext(tabId);
    if (cleanText(context.mallId) !== mallId) {
      throw Object.assign(new Error("当前 Temu 页面已经换了店铺，已停止提交，请重新点“一键核价”"), { code: "NOT_SUBMITTED" });
    }
    const decisions = Array.isArray(plan.decisions) ? plan.decisions : [];
    if (!decisions.length) throw Object.assign(new Error("没有要提交的商品"), { code: "NOT_SUBMITTED" });
    for (const batch of submissionBatches(decisions, pricingMode)) {
      await submitWithWait(() => runInTemuPage(tabId, "submit", { mallId, pricingMode, body: batch.body }));
    }
    const orderIds = decisions.map((item) => item.priceOrderId);
    const spuIds = [...new Set(decisions.map((item) => item.spuId).filter(Boolean))];
    let verification = { verified: false, appliedIds: [], pendingIds: orderIds, unknownIds: [] };
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, attempt ? 3000 : 1500));
      const check = await runInTemuPage(tabId, "checkSubmission", { mallId, pricingMode, orderIds, spuIds });
      verification = verificationFor(decisions, check);
      if (verification.verified) break;
    }
    return verification;
  }

  // ---- 报活动 ----
  function fen(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? money(number / 100) : 0;
  }

  function tieredFlag(item) {
    if (!item) return false;
    return /阶梯|ladder|tiered/i.test([item.activityName, item.activityThematicName].filter(Boolean).join(" "))
      || item.isLadder === true || item.tieredActivity === true
      || ["tieredActivityPrice", "tieredActivityPriceList", "ladderPriceList"].some((key) => item[key] != null);
  }

  // Temu 活动列表 → 一个“活动 + 主题”算一个报名单位。
  function flattenActivities(listResponse) {
    const source = listResponse && listResponse.result ? listResponse.result : listResponse || {};
    const output = [];
    for (const activity of Array.isArray(source.activityList) ? source.activityList : []) {
      const themes = Array.isArray(activity.thematicList) && activity.thematicList.length ? activity.thematicList : [null];
      for (const theme of themes) {
        const thematicId = theme && theme.activityThematicId;
        output.push({
          activityKey: `${activity.activityType || ""}:${thematicId || 0}`,
          activityType: Number(activity.activityType),
          activityThematicId: thematicId == null ? null : Number(thematicId),
          activityName: [activity.activityName, theme && theme.activityThematicName].filter(Boolean).join(" - "),
          tiered: tieredFlag(activity) || tieredFlag(theme),
          startTime: (theme && theme.startTime) || activity.startTime || null,
          endTime: (theme && theme.endTime) || activity.endTime || null,
        });
      }
    }
    return output;
  }

  // 把 Temu 的可报名商品压成引擎要的样子（价格换成元），只带算价和报名要用的字段。
  function normalizeActivityProduct(product, pricingMode) {
    const rawProductId = product.productId ?? product.spuId;
    const siteContainers = pricingMode === "half"
      ? (Array.isArray(product.activitySiteInfoList) ? product.activitySiteInfoList : [])
      : [{ siteId: null, siteName: "", skcList: product.skcList || [] }];
    let tiered = tieredFlag(product);
    const sites = siteContainers.map((site) => ({
      siteId: site.siteId ?? null,
      siteName: cleanText(site.siteName),
      skcs: (Array.isArray(site.skcList) ? site.skcList : []).map((skc) => ({
        skcId: String(skc.skcId ?? ""),
        rawSkcId: skc.skcId,
        extCode: cleanText(skc.extCode || skc.skcExtCode),
        skus: (Array.isArray(skc.skuList) ? skc.skuList : []).map((sku) => {
          if (tieredFlag(sku) || tieredFlag(skc)) tiered = true;
          const privilege = Number(sku.privilegeSuggestActivityPrice) || 0;
          return {
            skuId: String(sku.skuId ?? ""),
            rawSkuId: sku.skuId,
            extCode: cleanText(sku.extCode || sku.skuExtCode),
            dailyPrice: fen(skc.dailyPrice ?? sku.dailyPrice),
            suggestPrice: fen(privilege > 0 ? privilege : sku.suggestActivityPrice),
            referencePrice: fen(sku.rawSuggestActivityPrice || sku.recommendActivityPrice || skc.rawSuggestActivityPrice || skc.recommendActivityPrice) || null,
            suggestDiscount: (Number(sku.suggestActivityDiscount ?? skc.suggestActivityDiscount) || 0) / 10,
          };
        }),
      })),
    }));
    return {
      productId: String(rawProductId ?? ""),
      rawProductId,
      productName: cleanText(product.productName).slice(0, 200),
      imageUrl: cleanText(product.pictureUrl || product.productImageUrl),
      isApparel: product.isApparel === true,
      tiered,
      activityStock: Math.max(1, Math.floor(Number(product.privilegeSuggestActivityStock ?? product.suggestActivityStock ?? product.targetActivityStock) || 1)),
      sessionIds: Array.isArray(product.suggestEnrollSessionIdList) ? product.suggestEnrollSessionIdList : [],
      sites,
    };
  }

  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // 提交被 Temu 明确回“太频繁”（这批没收下）：等一会儿再发同一批，最多等 6 次（只对 429 重发）。
  // 别的错（没确认、被拒、换了店）照旧原样抛出，不重发。
  const SUBMIT_RATE_LIMIT_WAITS_MS = [5000, 10000, 15000, 20000, 30000, 30000];
  async function submitWithWait(task, onProgress) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await task();
      } catch (error) {
        if (error?.code !== "RATE_LIMITED" || attempt >= SUBMIT_RATE_LIMIT_WAITS_MS.length) throw error;
        const wait = Math.max(SUBMIT_RATE_LIMIT_WAITS_MS[attempt], Math.min(Number(error.retryAfterMs) || 0, 60000));
        onProgress?.(`Temu 说请求太频繁，这批没收下，等 ${Math.round(wait / 1000)} 秒再发…`);
        await pause(wait);
      }
    }
  }

  // 读当前店铺全部可报名活动和每个活动能报的商品；onProgress 给小窗显示进度。
  async function readActivities(tabId, onProgress) {
    const context = await readContext(tabId);
    let pricingMode = context.pricingMode === "full" ? "full" : "half";
    let list;
    try {
      list = await readWithWait("读活动列表", () => runInTemuPage(tabId, "activityList", { mallId: context.mallId, pricingMode }), onProgress);
    } catch (error) {
      if (!/mall type does not match|店铺类型不匹配/i.test(String(error?.message || ""))) throw error;
      pricingMode = pricingMode === "full" ? "half" : "full";
      list = await readWithWait("读活动列表", () => runInTemuPage(tabId, "activityList", { mallId: context.mallId, pricingMode }), onProgress);
    }
    const activities = flattenActivities(list);
    const output = [];
    const readErrors = [];
    for (let index = 0; index < activities.length; index += 1) {
      const activity = activities[index];
      onProgress?.(`正在读取活动 ${index + 1}/${activities.length}：${activity.activityName}`);
      const products = [];
      let searchScrollContext;
      try {
        for (let page = 1; page <= 400; page += 1) {
          let data;
          try {
            data = await readWithWait(`读活动「${activity.activityName}」`, () => runInTemuPage(tabId, "activityMatch", {
              mallId: context.mallId,
              pricingMode,
              activityType: activity.activityType,
              activityThematicId: activity.activityThematicId,
              searchScrollContext,
            }), onProgress);
          } catch (error) {
            // 被限流、换了店：整次停下，别的活动也别读了。
            if (["RATE_LIMITED", "MALL_CHANGED"].includes(error?.code)) throw error;
            throw Object.assign(error, { activityOnly: true });
          }
          products.push(...data.matchList.map((product) => normalizeActivityProduct(product, pricingMode)));
          if (!data.hasMore) break;
          if (products.length >= 20000) throw Object.assign(new Error("可报名商品超过 2 万个，请先在 Temu 缩小范围"), { activityOnly: true });
          searchScrollContext = data.searchScrollContext;
          await pause(1200 + Math.random() * 1300);
        }
        output.push({ ...activity, products });
      } catch (error) {
        if (!error?.activityOnly) throw error;
        readErrors.push(`${activity.activityName}：${cleanText(error.message)}`);
      }
      if (index < activities.length - 1) await pause(2500 + Math.random() * 3000);
    }
    return {
      mallId: context.mallId,
      storeName: cleanText(context.storeName).slice(0, 80),
      pricingMode,
      activityCount: activities.length,
      readErrors,
      activities: output,
    };
  }

  // 按引擎给的批次逐批报名，两批之间等 5 秒；Temu 没确认、被限流、换了店就停下，剩下的不发。
  async function submitActivityPlan(tabId, plan, onProgress) {
    const mallId = cleanText(plan.mallId);
    const pricingMode = plan.pricingMode === "full" ? "full" : "half";
    const context = await readContext(tabId);
    if (cleanText(context.mallId) !== mallId) {
      throw Object.assign(new Error("当前 Temu 页面已经换了店铺，已停止，请重新点“报活动”"), { code: "NOT_SUBMITTED" });
    }
    const batches = Array.isArray(plan.batches) ? plan.batches : [];
    const reports = [];
    let stopReason = "";
    for (let position = 0; position < batches.length; position += 1) {
      const batch = batches[position];
      if (stopReason) break;
      if (position) {
        onProgress?.(`等 5 秒再报下一批，避免操作太快…（${position}/${batches.length}）`);
        await pause(5000);
      }
      onProgress?.(`正在报名：${batch.activityName}（第 ${position + 1}/${batches.length} 批）`);
      try {
        const response = await submitWithWait(() => runInTemuPage(tabId, "activitySubmit", { mallId, pricingMode, body: batch.body }), onProgress);
        reports.push({ index: batch.index, response: { result: response.result || {} } });
      } catch (error) {
        const message = cleanText(error?.message) || "Temu 报名失败";
        if (error?.code === "REJECTED") {
          reports.push({ index: batch.index, error: message });
        } else if (error?.code === "MALL_CHANGED" || error?.code === "RATE_LIMITED") {
          // 在页面里核对店铺、或第一下就被限流：这批没发出去。
          reports.push({ index: batch.index, notSent: true, error: message });
          stopReason = message;
        } else {
          reports.push({ index: batch.index, unverified: true, error: message });
          stopReason = message;
        }
      }
    }
    return { reports, stopReason, total: batches.length };
  }

  // ---- 流量加速 ----
  function flowPageUrl(tabUrl) {
    try {
      const url = new URL(String(tabUrl || ""));
      const host = /^agentseller\.temu\.com$/i.test(url.hostname) ? "agentseller-us.temu.com" : url.hostname;
      return `https://${host}/main/flux-analysis`;
    } catch {
      return "https://agentseller-us.temu.com/main/flux-analysis";
    }
  }

  // 流量加速只读不写的请求（流量列表、档位价）被 Temu 限流时，等一会儿接着读，不整次报错。
  // 档位价按 10 个一批读，经常被限流，等一下再读就过了。
  const FLOW_READ_WAITS_MS = [3000, 6000, 10000, 15000, 20000, 30000];
  async function readWithWait(stage, task, onProgress) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await task();
      } catch (error) {
        if (error?.code !== "RATE_LIMITED" || attempt >= FLOW_READ_WAITS_MS.length) {
          if (error && error.message && !String(error.message).startsWith(stage)) error.message = `${stage}：${error.message}`;
          throw error;
        }
        const wait = Math.max(FLOW_READ_WAITS_MS[attempt], Math.min(Number(error.retryAfterMs) || 0, 60000));
        onProgress?.(`Temu 说请求太频繁，等 ${Math.round(wait / 1000)} 秒接着读…`);
        await pause(wait);
      }
    }
  }

  // 读商品流量列表里没在加速的商品（最多 50 页、5000 个）。
  async function readFlowList(tabId, onProgress) {
    const context = await readContext(tabId);
    const rows = [];
    let total = 0;
    for (let pageNumber = 1; pageNumber <= 50; pageNumber += 1) {
      onProgress?.(`正在读取商品流量列表，第 ${pageNumber} 页…`);
      const page = await readWithWait("读商品流量列表", () => runInTemuPage(tabId, "flowList", { mallId: context.mallId, pageNumber }), onProgress);
      total = page.total;
      rows.push(...page.rows.filter((row) => Number(row.flowGrowStatus) !== 1));
      if (page.size < 100 || pageNumber * 100 >= total) break;
      // 翻流量列表每页之间至少隔 1 秒，免得被限流。
      await pause(1000 + Math.random() * 1000);
    }
    const unique = [...new Map(rows.map((row) => [`${row.productId}:${row.siteId}`, row])).values()];
    return { mallId: context.mallId, storeName: cleanText(context.storeName).slice(0, 80), total, rows: unique };
  }

  // 全店近 7 天、昨天、今天、近 30 天的流量和出单。近 7 天必须读到；别的时段没读到就留着上次的，看板上会写是几号读的。
  async function readShopTraffic(tabId, onProgress) {
    const context = await readContext(tabId);
    const read = (timeDimension, label) => readWithWait(label, () => runInTemuPage(tabId, "shopTraffic", { mallId: context.mallId, timeDimension }), onProgress);
    onProgress?.("正在读全店近 7 天的流量和出单…");
    const week = await read(4, "读近 7 天流量");
    const extra = {};
    const missed = [];
    for (const [name, timeDimension, label] of week.rows.length ? [["yesterday", 1, "昨天"], ["today", 0, "今天"], ["month", 5, "近 30 天"]] : []) {
      await pause(1500 + Math.random() * 1000);
      onProgress?.(`正在读${label}的流量和出单…`);
      try {
        extra[name] = await read(timeDimension, `读${label}流量`);
      } catch (error) {
        if (error?.code === "MALL_CHANGED") throw error;
        missed.push(label);
      }
    }
    const tab = await chrome.tabs.get(tabId);
    const region = /^agentseller-([a-z0-9]+)\./i.exec(new URL(tab.url).hostname)?.[1] || "global";
    return { mallId: context.mallId, storeName: cleanText(context.storeName).slice(0, 80), region, week, ...extra, missed };
  }

  // 给引擎挑出来的商品读档位价，一批 30 个一次读，批间停 1～2 秒。
  async function readFlowTiers(tabId, mallId, items, onProgress) {
    const output = [];
    for (let index = 0; index < items.length; index += 30) {
      onProgress?.(`正在读取加速后的供货价 ${Math.min(index + 30, items.length)}/${items.length}…`);
      const batch = await readWithWait("读加速后的供货价", () => runInTemuPage(tabId, "flowTiers", { mallId, items: items.slice(index, index + 30) }), onProgress);
      output.push(...batch.rows);
      if (index + 30 < items.length) await pause(1000 + Math.random() * 1000);
    }
    return output;
  }

  // 一批最多 30 个、同一批里商品不重复（同一商品多个站点分到不同批）。
  function flowSubmitBatches(items) {
    const batches = [];
    let current = [];
    let ids = new Set();
    for (const item of items) {
      const id = String(item.productId);
      if (current.length >= 30 || ids.has(id)) {
        batches.push(current);
        current = [];
        ids = new Set();
      }
      current.push(item);
      ids.add(id);
    }
    if (current.length) batches.push(current);
    return batches;
  }

  // 按引擎给的清单一批批开启（一次开 30 个）；Temu 没确认、被限流等满、换了店就停下，剩下的不发。
  async function submitFlowPlan(tabId, plan, onProgress) {
    const mallId = cleanText(plan.mallId);
    const context = await readContext(tabId);
    if (cleanText(context.mallId) !== mallId) {
      throw Object.assign(new Error("当前 Temu 页面已经换了店铺，已停止，请重新点“流量加速”"), { code: "NOT_SUBMITTED" });
    }
    const items = Array.isArray(plan.items) ? plan.items : [];
    const batches = flowSubmitBatches(items);
    const results = [];
    let stopReason = "";
    let done = 0;
    for (let position = 0; position < batches.length; position += 1) {
      const batch = batches[position];
      onProgress?.(`正在开启流量加速 ${Math.min(done + batch.length, items.length)}/${items.length}（第 ${position + 1}/${batches.length} 批）…`);
      try {
        const outcome = await submitWithWait(() => runInTemuPage(tabId, "flowSubmitBatch", { mallId, items: batch }), onProgress);
        results.push(...outcome.rows.map((row) => ({ rowId: row.rowId, status: row.status, ...(row.error ? { error: cleanText(row.error) } : {}) })));
        if (outcome.stopReason) {
          stopReason = cleanText(outcome.stopReason);
          break;
        }
      } catch (error) {
        // 复查档位价时被限流等满、换了店、读失败：这批没发开启请求。
        stopReason = cleanText(error?.message) || "Temu 没确认开启";
        break;
      }
      done += batch.length;
      if (position < batches.length - 1) await pause(1000 + Math.random() * 1000);
    }
    return { results, stopReason, notSent: items.length - results.length };
  }

  const ACTIVITY_PAGE_URL = "https://agentseller.temu.com/activity/marketing-activity";

  // ---- 售后----
  // 读法照趣制造运营系统的日报插件 2.4.202「退款同步」（实际在用）：只能在 Temu「退货退款」页里读，
  // 用页面自己的请求通道（签名由页面带），列表一页 10 张，退款金额要按单读详情。每次请求前停 1.2 秒。
  const AFTER_SALES_PATH = "/mmsos/return-refund-list.html";
  function afterSalesPageUrl(tabUrl) {
    try {
      const url = new URL(String(tabUrl || ""));
      // 全球站、美国站、欧区（agentseller-eu）等都有自己的「退货退款」页，在哪个站就读哪个站；不是卖家后台才退到美国站。
      // 原来只认全球站和美国站，欧区点“同步售后”会被跳去美国站，欧区的单一直读不到。
      const host = /^agentseller(?:-[a-z0-9-]+)?\.temu\.com$/i.test(url.hostname) ? url.hostname : "agentseller-us.temu.com";
      return `https://${host}${AFTER_SALES_PATH}`;
    } catch {
      return `https://agentseller-us.temu.com${AFTER_SALES_PATH}`;
    }
  }
  function onAfterSalesPage(tabUrl) {
    try {
      const url = new URL(String(tabUrl || ""));
      return /^agentseller(?:-[a-z0-9-]+)?\.temu\.com$/i.test(url.hostname) && url.pathname === AFTER_SALES_PATH;
    } catch {
      return false;
    }
  }

  // 在 Temu 页面里跑（MAIN world），用到的东西都写在函数里面。
  async function afterSalesPageRequest(operation, payload) {
    const text = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
    function currentStore() {
      const initial = globalThis.__INITIAL_PROPS__?.store;
      if (initial?.mallid && typeof initial.$axiosHttp?.post === "function") return initial;
      // 页面是前端渲染时没有 __INITIAL_PROPS__，从表格那一层往上找页面自己的 store。
      const row = document.querySelector?.("tbody tr");
      let fiber = row?.[Object.keys(row || {}).find((key) => key.startsWith("__reactFiber"))];
      for (let depth = 0; fiber && depth < 80; depth += 1, fiber = fiber.return) {
        const candidate = fiber.memoizedProps?.store;
        if (candidate?.mallid && typeof candidate.$axiosHttp?.post === "function") return candidate;
      }
      return null;
    }
    const visibleStore = () => {
      const header = text(document.body?.innerText);
      return (header.match(/履约中心\s+(?:\d+\+?\s*)?消息\s+(?:\d+\+?\s*)?(.+?)\s+首页/)
        || header.match(/规则中心\s+(?:(?:\d+\+?|消息|客服|反馈)\s+)*(.+?)\s+首页/))?.[1]?.trim() || "";
    };
    try {
      if (location.pathname !== "/mmsos/return-refund-list.html") throw Object.assign(new Error("请在 Temu「退货退款」页面同步售后"), { code: "AFTER_SALES_PAGE_REQUIRED" });
      const store = currentStore();
      if (!store) {
        if (/暂无数据|暂无售后|没有数据/.test(text(document.body?.innerText))) return { empty: true, storeName: visibleStore() };
        throw Object.assign(new Error("Temu 售后页还没加载完"), { code: "NOT_READY" });
      }
      const mallId = String(store.mallid || "");
      if (operation === "context") return { mallId, storeName: visibleStore() };
      if (payload?.mallId && String(payload.mallId) !== mallId) throw Object.assign(new Error("Temu 页面已经换了店铺，已停止，请重新同步"), { code: "STORE_CHANGED" });
      async function query(url, body) {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        let timer;
        try {
          const response = await Promise.race([
            store.$axiosHttp.post(url, body),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Temu 售后读取超时")), 30000); }),
          ]);
          const data = response?.data ?? response;
          if (response?.status === 429 || data?.error_code === 40002) throw Object.assign(new Error("Temu 说请求太频繁"), { code: "RATE_LIMITED", retryAfterMs: 60000 });
          if (data?.success !== true || !data.result) throw new Error(text(data?.errorMsg) || "Temu 没返回售后数据");
          return data.result;
        } catch (error) {
          const response = error?.response;
          if (error?.code === "RATE_LIMITED" || response?.status === 429 || response?.data?.error_code === 40002) {
            throw Object.assign(new Error("Temu 说请求太频繁"), { code: "RATE_LIMITED", retryAfterMs: 60000 });
          }
          throw error;
        } finally {
          clearTimeout(timer);
        }
      }
      if (operation === "list") {
        const pageNumber = Math.max(1, Math.min(200, Math.trunc(Number(payload?.pageNumber) || 1)));
        const data = await query("/garen/mms/afterSales/queryReturnAndRefundPaList", {
          pageNumber, pageSize: 10, groupSearchType: 0, timeSearchType: 5000,
          reverseSignedTimeSearchType: 7000, selectOnlyRefund: true, selectReturnRefund: true,
        });
        const page = data.mmsPageVO;
        if (!Array.isArray(page?.data)) throw new Error("Temu 售后列表没完整返回");
        const node = (record, type) => text(record.operateNodeVOList?.find((item) => item.operateNodeType === type)?.operateTimeStr);
        return {
          total: Number(page.totalCount) || 0,
          rows: page.data.map((record) => ({
            parentSn: text(record.parentAfterSalesSn),
            orderSn: text(record.parentOrderSn),
            type: Number(record.afterSalesType) || 0,
            typeText: text(record.afterSalesTypeDesc),
            statusText: text(record.parentAfterSalesStatusDesc),
            reason: text(record.afterSalesReasonListDesc),
            region: text(record.regionName1),
            requestedAt: node(record, 1),
            refundedAt: node(record, 4),
            items: (Array.isArray(record.afterSalesItemVOList) ? record.afterSalesItemVOList : []).map((item) => ({
              sn: text(item.afterSalesSn),
              skuId: text(item.productSkuId),
              spuId: text(item.productSpuId),
              goodsName: text(item.goodsName).slice(0, 300),
              goodsSpec: text(item.goodsSpec).slice(0, 200),
              thumb: /^https:\/\//i.test(item.goodsThumbUrl || "") ? item.goodsThumbUrl : "",
              quantity: Number(item.applyReturnGoodsNumber) || 0,
              reason: text(item.afterSalesReasonDesc),
            })),
          })),
        };
      }
      if (operation === "detail") {
        const detail = await query(Number(payload?.type) === 1 ? "/garen/mms/afterSales/queryRefundDetails" : "/garen/mms/afterSales/queryReturnDetails", {
          parentOrderSn: payload?.orderSn, parentAfterSalesSn: payload?.parentSn,
        });
        if (detail.parentAfterSalesSn !== payload?.parentSn) throw new Error("Temu 售后详情和列表对不上");
        return {
          statusText: text(detail.parentAfterSalesStatusDesc),
          createdAt: text(detail.createdAtStr),
          items: (Array.isArray(detail.afterSalesItemVOList) ? detail.afterSalesItemVOList : []).map((item) => ({
            sn: text(item.afterSalesSn),
            refundAmount: text(item.refundAmount),
            requestedAmount: text(item.applyRefundAmountStr),
          })),
        };
      }
      throw new Error("不支持的操作");
    } catch (error) {
      return {
        __kukuError: String(error?.message || error || "Temu 请求失败"),
        __kukuCode: String(error?.code || ""),
        __kukuRetryAfterMs: Number(error?.retryAfterMs) || 0,
      };
    }
  }

  async function runAfterSalesInPage(tabId, operation, payload) {
    const results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: "MAIN",
      func: afterSalesPageRequest,
      args: [operation, payload || {}],
    });
    const result = results?.[0]?.result;
    if (result == null) throw new Error("Temu 页面没有返回售后数据，请刷新 Temu 页面后重试");
    if (result.__kukuError) {
      throw Object.assign(new Error(result.__kukuError), { code: result.__kukuCode || "", retryAfterMs: Number(result.__kukuRetryAfterMs) || 0 });
    }
    return result;
  }

  // “¥12.34”“US$1.20”这种拆成金额和币种。
  // 金额写法：美国站“$17.95”；欧区可能是“€12.34”“12,34 €”“1.234,56 €”、英镑“£”、波兰“zł”等，符号在前在后都认。
  const AFTER_SALE_CURRENCIES = [
    [/^(?:US\$|USD|\$)$/i, "USD"], [/^(?:¥|￥|CNY|RMB)$/i, "CNY"], [/^(?:€|EUR)$/i, "EUR"], [/^(?:£|GBP)$/i, "GBP"],
    [/^(?:zł|PLN)$/i, "PLN"], [/^(?:kr|SEK)$/i, "SEK"], [/^(?:CHF)$/i, "CHF"], [/^(?:Kč|CZK)$/i, "CZK"], [/^(?:Ft|HUF)$/i, "HUF"],
    [/^(?:lei|RON)$/i, "RON"], [/^(?:DKK)$/i, "DKK"], [/^(?:NOK)$/i, "NOK"],
  ];
  function parseAfterSaleAmount(value) {
    const raw = cleanText(value).replace(/\u00a0/g, " ");
    const match = raw.match(/^([^\d\s-]+)?\s*(\d[\d.,\s]*)\s*([^\d\s]+)?$/);
    if (!match || (match[1] && match[3]) || (!match[1] && !match[3])) return null;
    const symbol = match[1] || match[3];
    const currency = AFTER_SALE_CURRENCIES.find(([pattern]) => pattern.test(symbol))?.[1];
    if (!currency) return null;
    let digits = match[2].replace(/\s/g, "");
    // 最后一个点或逗号后面是 1～2 位就是小数点，其余的点、逗号都是千位分隔。
    const decimal = digits.match(/[.,](\d{1,2})$/);
    digits = decimal ? `${digits.slice(0, -decimal[0].length).replace(/[.,]/g, "")}.${decimal[1]}` : digits.replace(/[.,]/g, "");
    const amount = Number(digits);
    if (!Number.isFinite(amount) || amount < 0) return null;
    return { amount, currency };
  }


  // Temu 售后页的时间是“2026年12月13日 3:39”这种写法，也兼容“2026-12-13 03:39:00”。按北京时间算。
  function parseTemuTime(value) {
    const text = cleanText(value);
    const match = text.match(/^(\d{4})\s*[年\-/.]\s*(\d{1,2})\s*[月\-/.]\s*(\d{1,2})\s*日?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (!match) return NaN;
    const [, y, mo, d, h = "0", mi = "0", sec = "0"] = match;
    return Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h) - 8, Number(mi), Number(sec));
  }

  // 等售后页加载好（表格出来、页面的 store 能找到），最多等 20 秒。
  async function readAfterSalesContext(tabId) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await runAfterSalesInPage(tabId, "context");
      } catch (error) {
        if (error?.code !== "NOT_READY" || attempt >= 9) throw error;
        await pause(2000);
      }
    }
  }

  // 读售后列表：一页 10 张，最多 200 页；整页都早于 sinceMs 就不往后翻。
  async function readAfterSaleList(tabId, mallId, sinceMs, onProgress) {
    const rows = [];
    let total = 0;
    for (let pageNumber = 1; pageNumber <= 200; pageNumber += 1) {
      onProgress?.(`正在读售后列表，第 ${pageNumber} 页${total ? `（共 ${total} 张）` : ""}…`);
      const page = await readWithWait("读售后列表", () => runAfterSalesInPage(tabId, "list", { mallId, pageNumber }), onProgress);
      total = page.total;
      rows.push(...page.rows);
      const times = page.rows.map((row) => parseTemuTime(row.requestedAt)).filter(Number.isFinite);
      if (page.rows.length < 10 || pageNumber * 10 >= total) break;
      if (times.length && times.every((time) => time < sinceMs)) break;
    }
    return { total, rows };
  }

  async function readAfterSaleDetail(tabId, mallId, row, onProgress) {
    return readWithWait("读售后详情", () => runAfterSalesInPage(tabId, "detail", { mallId, parentSn: row.parentSn, orderSn: row.orderSn, type: row.type }), onProgress);
  }

  root.KukuTemuAdapter = {
    ACTIVITY_PAGE_URL,
    afterSalesPageUrl,
    onAfterSalesPage,
    readAfterSalesContext,
    readAfterSaleList,
    readAfterSaleDetail,
    parseAfterSaleAmount,
    parseTemuTime,
    readFlowList,
    readShopTraffic,
    readFlowTiers,
    submitFlowPlan,
    flowPageUrl,
    readContext,
    countPending,
    readPending,
    submitPlan,
    normalizeGoods,
    submissionBatches,
    verificationFor,
    temuSellerOrigin,
    readActivities,
    submitActivityPlan,
    normalizeActivityProduct,
    flattenActivities,
  };
})(typeof globalThis !== "undefined" ? globalThis : self);
