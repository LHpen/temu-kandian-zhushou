// 在 Temu「商品流量」页记下页面自己查询流量列表时带的 Anti-Content 签名，
// 插件读流量列表时照着带上（Temu 这个接口没有签名会被拒）。
// 只记签名和筛选条件，不改页面自己的请求。
(function () {
  "use strict";
  const key = "__kukuFlowQueryV1";
  if (globalThis[key]) return;
  const state = globalThis[key] = { revision: 0, ready: false, antiContent: "", mallId: "", href: "" };
  const LIST_PATH = "/api/flow/analysis/list";
  const mall = () => localStorage.getItem("agentseller-mall-info-id") || localStorage.getItem("db-MallId") || "";
  // Temu 页面自己的请求都带 Anti-Content，报活动不带会被限流或 403。
  // 这里顺手记下页面任何请求带的最新签名，插件自己的请求照着带（页面签名函数拿不到时用）。
  function remember(headers) {
    try {
      const value = new Headers(headers || {}).get("anti-content");
      if (value) Object.assign(state, { lastAnti: value, lastAntiAt: Date.now() });
    } catch (_) {}
  }
  function begin(url, headers) {
    remember(headers);
    try {
      if (new URL(url, location.href).pathname !== LIST_PATH) return null;
      const requestHeaders = new Headers(headers || {});
      if (requestHeaders.has("X-Kuku-Flow-Read")) return null;
      const revision = ++state.revision;
      Object.assign(state, {
        ready: false,
        mallId: String(requestHeaders.get("mallid") || mall()),
        antiContent: requestHeaders.get("anti-content") || state.antiContent || "",
        href: location.pathname,
      });
      return revision;
    } catch (_) { return null; }
  }
  function finish(revision, json) {
    if (revision !== null && state.revision === revision) state.ready = json?.success === true && json?.errorCode === 1000000;
  }
  const originalFetch = globalThis.fetch;
  globalThis.fetch = function (input, options) {
    const request = input instanceof Request ? input : null;
    const url = request ? request.url : input;
    const revision = begin(url, options?.headers || request?.headers);
    const result = originalFetch.apply(this, arguments);
    if (revision !== null) result.then((response) => response.clone().json()).then((json) => finish(revision, json)).catch(() => {});
    return result;
  };
  const requests = new WeakMap();
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalHeader = XMLHttpRequest.prototype.setRequestHeader;
  const originalSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url) {
    requests.set(this, { url, headers: {} });
    return originalOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    const info = requests.get(this);
    if (info) info.headers[name] = value;
    return originalHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function () {
    const info = requests.get(this);
    const revision = info ? begin(info.url, info.headers) : null;
    if (revision !== null) {
      this.addEventListener("load", () => {
        try { finish(revision, this.responseType === "json" ? this.response : JSON.parse(this.responseText)); } catch (_) {}
      }, { once: true });
    }
    return originalSend.apply(this, arguments);
  };
})();
