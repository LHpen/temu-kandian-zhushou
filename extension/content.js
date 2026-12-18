// Temu 看店助手：在 Temu 卖家后台右侧放“一键核价”“报活动”“流量加速”三个按钮，点开后先给客户看结果，确认后才提交。
(() => {
  if (!/^agentseller(?:-[a-z0-9-]+)?\.temu\.com$/i.test(location.hostname)) return;
  if (window.top !== window || document.getElementById("kuku-pricing-root")) return;

  const COUNT_REFRESH_MS = 30 * 60 * 1000;
  const ACTION_TEXT = { agree: "同意", reprice: "重报", reject: "拒绝" };
  const SKIP_TEXT = {
    missing_supply: "没填进价",
    missing_weight: "缺包装重量",
    mixed_review: "需手动处理",
    invalid_price: "价格异常",
  };

  const host = document.createElement("div");
  host.id = "kuku-pricing-root";
  document.documentElement.appendChild(host);
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `
    <style>
      :host { all: initial; }
      * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }
      /* 右边只留一个小入口，点开是三项菜单；小窗顶部可切换三项。 */
      .launcher { position: fixed; right: 0; top: 46%; z-index: 2147483000; display: flex; flex-direction: column; align-items: center; gap: 4px;
        width: 40px; padding: 10px 0; border: 0; border-radius: 12px 0 0 12px; background: #111827; color: #fff; cursor: pointer;
        box-shadow: 0 6px 18px rgba(15,23,42,.22); font-size: 12px; line-height: 1.2; letter-spacing: 1px; transition: width .15s; }
      .launcher:hover { width: 44px; background: #0b1220; }
      .launcher .logo { width: 22px; height: 22px; border-radius: 6px; background: linear-gradient(135deg, #3b82f6, #14b8a6); display: grid; place-items: center; font-size: 12px; font-weight: 700; letter-spacing: 0; }
      .launcher .word { writing-mode: vertical-rl; }
      .count { min-width: 18px; padding: 1px 5px; border-radius: 9px; background: #ef4444; color: #fff; font-size: 11px; text-align: center; letter-spacing: 0; }
      .count:empty { display: none; }
      .menu { position: fixed; right: 48px; top: calc(46% - 20px); z-index: 2147483001; width: 220px; padding: 6px; border-radius: 12px; background: #fff;
        border: 1px solid #e5e7eb; box-shadow: 0 12px 32px rgba(15,23,42,.18); display: none; }
      .menu-open .menu { display: block; }
      .item { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 10px; border: 0; border-radius: 8px; background: none; cursor: pointer; text-align: left; color: #111827; }
      .item:hover { background: #f3f4f6; }
      .item .ico { width: 30px; height: 30px; border-radius: 8px; display: grid; place-items: center; flex: none; }
      .item .ico svg { width: 16px; height: 16px; }
      .item .txt { flex: 1; min-width: 0; }
      .item .txt b { display: block; font-size: 14px; font-weight: 600; }
      .item .txt small { display: block; font-size: 12px; color: #6b7280; margin-top: 1px; }
      .ico.pricing { background: #eff6ff; color: #2563eb; }
      .ico.activity { background: #fff7ed; color: #ea580c; }
      .ico.shop { background: #eff6ff; color: #2563eb; }
      .ico.flow { background: #ecfdf5; color: #059669; }
      .ico.after { background: #fdf2f8; color: #db2777; }
      .ico.auto { background: linear-gradient(135deg, #3b82f6, #14b8a6); color: #fff; }
      .item.auto { margin-bottom: 4px; border-bottom: 1px solid #f1f5f9; border-radius: 8px 8px 0 0; }
      .steps { margin: 4px 0 0; padding: 0; list-style: none; }
      .steps li { display: flex; gap: 10px; align-items: flex-start; padding: 10px 2px; border-bottom: 1px solid #f3f4f6; font-size: 13px; }
      .steps li:last-child { border-bottom: 0; }
      .steps .dot { width: 20px; height: 20px; border-radius: 50%; flex: none; display: grid; place-items: center; font-size: 12px; color: #fff; background: #d1d5db; }
      .steps .done .dot { background: #10b981; }
      .steps .skip .dot { background: #9ca3af; }
      .steps .fail .dot { background: #ef4444; }
      .steps .run .dot { background: #3b82f6; }
      .steps b { display: block; font-size: 14px; color: #111827; }
      .steps small { display: block; color: #6b7280; margin-top: 2px; line-height: 1.5; }
      .tabs { display: flex; gap: 4px; padding: 6px 12px 0; border-bottom: 1px solid #eef0f3; }
      .tab { flex: 1; padding: 8px 0 9px; border: 0; border-bottom: 2px solid transparent; background: none; font-size: 13px; color: #6b7280; cursor: pointer; }
      .tab.active { color: #111827; font-weight: 600; border-bottom-color: #111827; }
      .tab:disabled { cursor: not-allowed; opacity: .5; }
      /* 右边浮动小窗，不压暗页面，高度跟着内容走，页面照常能点。 */
      .mask { display: none; }
      .panel { position: fixed; top: 72px; right: 16px; z-index: 2147483002; width: min(400px, calc(100vw - 32px)); max-height: calc(100vh - 96px);
        background: #fff; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden;
        display: none; flex-direction: column; box-shadow: 0 12px 32px rgba(15,23,42,.18); color: #111827; }
      .open .panel { display: flex; }
      header { display: flex; align-items: center; gap: 8px; padding: 12px 14px 6px 16px; }
      header .logo { width: 20px; height: 20px; border-radius: 6px; background: linear-gradient(135deg, #3b82f6, #14b8a6); color: #fff; display: grid; place-items: center; font-size: 11px; font-weight: 700; flex: none; }
      header h2 { margin: 0; font-size: 16px; font-weight: 600; flex: 1; }
      header small { color: #6b7280; font-size: 12px; font-weight: 400; margin-left: 6px; }
      .close { border: 0; background: none; font-size: 20px; line-height: 1; color: #6b7280; cursor: pointer; padding: 4px; }
      .body { flex: 1; overflow: auto; padding: 14px 16px; }
      footer { display: flex; gap: 8px; padding: 12px 16px; border-top: 1px solid #eef0f3; }
      footer:empty { display: none; }
      button.primary, button.ghost { height: 38px; padding: 0 16px; border-radius: 8px; font-size: 14px; cursor: pointer; }
      button.primary { flex: 1; border: 0; background: #1f2937; color: #fff; }
      button.primary:hover { background: #111827; }
      button.ghost { border: 1px solid #d1d5db; background: #fff; color: #374151; }
      .state { padding: 20px 8px; text-align: center; color: #4b5563; font-size: 14px; line-height: 1.7; }
      .state b { display: block; color: #111827; font-size: 16px; margin-bottom: 4px; }
      .state button { margin-top: 14px; }
      .rule { display: flex; justify-content: space-between; gap: 8px; padding: 10px 12px; border-radius: 8px; background: #f6f7f9; font-size: 13px; color: #374151; }
      .rule a { color: #2563eb; cursor: pointer; text-decoration: none; white-space: nowrap; }
      .chips { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 0; }
      .chip { padding: 8px 10px; border-radius: 8px; font-size: 12px; }
      .chip strong { display: block; font-size: 20px; font-weight: 600; }
      .chip.agree { background: #e9f7ef; color: #146c3b; }
      .chip.reprice { background: #e8f0fe; color: #1d4fb8; }
      .chip.reject { background: #fdecea; color: #b42318; }
      .chip.skip { background: #f3f4f6; color: #4b5563; }
      .chips.pick .chip { cursor: pointer; border: 2px solid transparent; }
      .chips.pick .chip.on { border-color: currentColor; }
      .chips.pick .chip:not(.on) { opacity: .55; }
      .chips.pick.all .chip { opacity: 1; }
      .row { display: flex; gap: 10px; align-items: center; padding: 10px 0; border-bottom: 1px solid #f0f1f3; }
      .row img, .row .ph { width: 44px; height: 44px; border-radius: 6px; object-fit: cover; background: #f3f4f6; flex: none; }
      .row .info { flex: 1; min-width: 0; }
      .row .name { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .row .meta { font-size: 12px; color: #6b7280; margin-top: 2px; }
      .row .tag { flex: none; font-size: 12px; padding: 3px 8px; border-radius: 6px; }
      .tag.agree { background: #e9f7ef; color: #146c3b; }
      .tag.reprice { background: #e8f0fe; color: #1d4fb8; }
      .tag.reject { background: #fdecea; color: #b42318; }
      .tag.skip { background: #f3f4f6; color: #4b5563; }
      .note { font-size: 12px; color: #6b7280; margin-top: 10px; line-height: 1.6; }
      .chip.boost, .tag.boost { background: #e6f6f4; color: #0f766e; }
      .row-check { width: 16px; height: 16px; margin: 0; flex: none; }
      .chips.three { grid-template-columns: repeat(3, 1fr); }
      .chip.enroll { background: #e9f7ef; color: #146c3b; }
      .chip.blocked { background: #fdecea; color: #b42318; }
      .tag.enroll { background: #e9f7ef; color: #146c3b; }
      .tag.blocked { background: #fdecea; color: #b42318; }
      .act { margin-top: 12px; border: 1px solid #eef0f3; border-radius: 8px; }
      .act-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; background: #f9fafb; border-radius: 8px 8px 0 0; font-size: 13px; cursor: pointer; }
      .act-head input { width: 16px; height: 16px; margin: 0; flex: none; }
      .act-head .title { flex: 1; min-width: 0; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .act-head .sub { color: #6b7280; font-size: 12px; white-space: nowrap; }
      .act .rows { padding: 0 12px; }
      .act .more { padding: 8px 0; font-size: 12px; color: #6b7280; }
      .spinner { width: 28px; height: 28px; margin: 0 auto 12px; border: 3px solid #e5e7eb; border-top-color: #1f2937; border-radius: 50%; animation: spin 0.9s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }
    </style>
    <button class="launcher" type="button" aria-label="看店助手"><span class="logo">运</span><span class="word">运营</span><span class="count"></span></button>
    <div class="menu" role="menu">
      <button class="item auto" type="button" data-mode="auto"><span class="ico auto"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 3l14 9-14 9V3z"/></svg></span><span class="txt"><b>一键自动运营</b><small>读数据、核价、报活动、加速一次做完</small></span></button>
      <button class="item" type="button" data-mode="pricing"><span class="ico pricing"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg></span><span class="txt"><b>一键核价</b><small>按利润同意、重报或拒绝</small></span><span class="count"></span></button>
      <button class="item" type="button" data-mode="activity"><span class="ico activity"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/></svg></span><span class="txt"><b>报活动</b><small>按保底价报名 Temu 活动</small></span></button>
      <button class="item" type="button" data-mode="flow"><span class="ico flow"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2 3 14h9l-1 8 10-12h-9z"/></svg></span><span class="txt"><b>流量加速</b><small>档位价够赚才开</small></span></button>
      <button class="item" type="button" data-mode="shop"><span class="ico shop"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg></span><span class="txt"><b>同步店铺数据</b><small>曝光、点击、出单读到中控台看</small></span></button>
      <button class="item" type="button" data-mode="afterSales"><span class="ico after"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg></span><span class="txt"><b>同步售后</b><small>把近 90 天售后单读到中控台看</small></span></button>
    </div>
    <div class="mask"></div>
    <section class="panel" role="dialog" aria-label="看店助手">
      <header><span class="logo">运</span><h2><span class="title">一键核价</span><small class="store"></small></h2><button class="close" type="button" aria-label="关闭">×</button></header>
      <nav class="tabs"><button class="tab" type="button" data-mode="pricing">一键核价</button><button class="tab" type="button" data-mode="activity">报活动</button><button class="tab" type="button" data-mode="flow">流量加速</button><button class="tab" type="button" data-mode="shop">店铺数据</button><button class="tab" type="button" data-mode="afterSales">售后</button></nav>
      <div class="body"></div>
      <footer></footer>
    </section>
  `;

  const wrap = document.createElement("div");
  while (root.firstChild) wrap.appendChild(root.firstChild);
  root.appendChild(wrap);
  const $ = (selector) => root.querySelector(selector);
  const launcher = $(".launcher");
  const panelTitle = $("header .title");
  const countBadges = [...root.querySelectorAll(".launcher .count, .item .count")];
  const body = $(".body");
  const footer = $("footer");
  const storeLabel = $(".store");
  let busy = false;
  let currentPreview = null;
  let mode = "pricing";
  let activityPreview = null;
  const checkedActivities = new Set();

  function send(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: "插件已更新，请刷新这个 Temu 页面后再试" });
            return;
          }
          resolve(response || { ok: false, error: "插件没有返回结果" });
        });
      } catch {
        resolve({ ok: false, error: "插件已更新，请刷新这个 Temu 页面后再试" });
      }
    });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function button(text, className, onClick) {
    const node = el("button", className, text);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  }

  function money(value) {
    return `¥${Number(value || 0).toFixed(2)}`;
  }

  function range(value) {
    const min = Number(value?.min || 0);
    const max = Number(value?.max || 0);
    if (!min && !max) return "—";
    return min === max ? money(min) : `${money(min)}~${money(max)}`;
  }

  function setCount(total) {
    const text = total > 0 ? (total > 99 ? "99+" : String(total)) : "";
    for (const badge of countBadges) badge.textContent = text;
  }

  function showState(title, text, actions = []) {
    body.replaceChildren();
    footer.replaceChildren();
    const box = el("div", "state");
    box.appendChild(el("b", "", title));
    if (text) box.appendChild(el("div", "", text));
    for (const action of actions) box.appendChild(action);
    body.appendChild(box);
  }

  function showLoading(text) {
    body.replaceChildren();
    footer.replaceChildren();
    const box = el("div", "state");
    box.appendChild(el("div", "spinner"));
    box.appendChild(el("div", "loading-text", text));
    body.appendChild(box);
  }

  // 后台读活动、报名时会把进度发过来，显示在转圈下面。
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== "kuku-progress") return;
    const line = body.querySelector(".loading-text");
    if (line && message.text) line.textContent = message.text;
  });

  // 打开中控台的某个页签（rules 规则设置、costs 商品成本、pricing / activity / flow 记录、afterSales 售后）。
  function openSite(tab) {
    send({ type: "kuku-open-site", tab });
  }

  function showError(response) {
    const retry = mode === "auto" ? runAuto : mode === "activity" ? runActivityPreview : mode === "flow" ? runFlowPreview : mode === "shop" ? runShopSync : mode === "afterSales" ? runAfterSalesSync : runPreview;
    const title = mode === "auto" ? "自动运营没跑起来" : mode === "activity" ? "这次没报成" : mode === "flow" ? "这次没开成" : mode === "shop" ? "店铺数据没同步成" : mode === "afterSales" ? "售后没同步成" : "这次没核成";
    showState(title, response.error || "出错了，请重试", [button("重试", "primary", () => retry())]);
  }

  function rowTag(row) {
    if (ACTION_TEXT[row.status]) return el("span", `tag ${row.status}`, ACTION_TEXT[row.status]);
    return el("span", "tag skip", SKIP_TEXT[row.status] || "跳过");
  }

  function rowMeta(row) {
    const parts = [`成本 ${range(row.cost)}`, `平台给 ${range(row.review)}`];
    if (row.siteName) parts.unshift(row.siteName);
    if (row.status === "reprice") parts.push(`报 ${range(row.proposed)} · 第 ${row.round}/${row.maxRetries} 次`);
    if (row.status === "agree") parts.push(`每件赚 ${range(row.reviewProfit)}`);
    if (row.status === "reject") {
      parts.push(Number(row.reviewProfit?.min) < 0
        ? `按平台价每件亏 ${money(Math.abs(row.reviewProfit.min))}`
        : `每件只赚 ${range(row.reviewProfit)}，重报次数用完`);
    }
    if (!ACTION_TEXT[row.status]) return row.reason || parts.join(" · ");
    return parts.join(" · ");
  }

  function showPreview(preview, justSubmitted = 0) {
    currentPreview = preview;
    storeLabel.textContent = preview.storeName || "";
    body.replaceChildren();
    footer.replaceChildren();

    const rule = el("div", "rule");
    const formula = String(preview.rule?.costFormula || "");
    const extra = Number(preview.rule?.extraCost || 0);
    const costText = formula && formula !== "进价"
      ? `，成本 = ${formula}`
      : extra ? `，运费包装等每件另算 ${money(extra)}` : "";
    rule.appendChild(el("span", "", `每件至少赚 ${money(preview.rule?.minProfit)}${costText}`));
    const change = el("a", "", "去中控台修改");
    change.addEventListener("click", () => openSite("rules"));
    rule.appendChild(change);
    body.appendChild(rule);

    const counts = preview.actionCounts || {};
    // 点“同意、重报、拒绝、跳过”只看那一类，再点一次看全部。
    const bucketOf = (row) => (["agree", "reprice", "reject"].includes(row.status) ? row.status : "skip");
    let picked = "";
    const chips = el("div", "chips pick all");
    const chipEls = {};
    const list = el("div", "list");
    const shownNote = el("div", "note");
    for (const [key, label] of [["agree", "赚钱 · 同意"], ["reprice", "不够 · 重报"], ["reject", "亏钱 · 拒绝"], ["skip", "跳过"]]) {
      const chip = el("div", `chip ${key}`);
      chip.setAttribute("role", "button");
      chip.title = "点一下只看这一类，再点一下看全部";
      chip.appendChild(el("strong", "", String(key === "skip" ? counts.exception || 0 : counts[key] || 0)));
      chip.appendChild(el("span", "", label));
      chip.addEventListener("click", () => {
        picked = picked === key ? "" : key;
        chips.classList.toggle("all", !picked);
        for (const [name, node] of Object.entries(chipEls)) node.classList.toggle("on", name === picked);
        renderRows();
      });
      chipEls[key] = chip;
      chips.appendChild(chip);
    }
    body.appendChild(chips);
    body.appendChild(list);
    body.appendChild(shownNote);

    const order = { agree: 0, reprice: 1, reject: 2 };
    const allRows = [...(preview.rows || [])].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));
    function renderRows() {
    list.replaceChildren();
    const rows = picked ? allRows.filter((row) => bucketOf(row) === picked) : allRows;
    const total = picked ? Number(picked === "skip" ? counts.exception || 0 : counts[picked] || 0) : 0;
    shownNote.textContent = picked && total > rows.length ? `这一类共 ${total} 个，这里列出前 ${rows.length} 个。` : "";
    shownNote.style.display = shownNote.textContent ? "" : "none";
    if (picked && !rows.length) list.appendChild(el("div", "note", "这一类没有商品。"));
    for (const row of rows) {
      const line = el("div", "row");
      if (row.imageUrl && /^https:\/\//i.test(row.imageUrl)) {
        const image = el("img");
        image.src = row.imageUrl;
        image.alt = "";
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        line.appendChild(image);
      } else {
        line.appendChild(el("div", "ph"));
      }
      const info = el("div", "info");
      info.appendChild(el("div", "name", row.productName || "未命名商品"));
      info.appendChild(el("div", "meta", rowMeta(row)));
      line.appendChild(info);
      line.appendChild(rowTag(row));
      list.appendChild(line);
    }
    }
    renderRows();
    if ((counts.exception || 0) > 0) {
      body.appendChild(el("div", "note", "跳过的商品这次不会动，在 Temu 手动处理就行。"));
    }
    const missingCost = Number(preview.missingCostCount || 0);
    if (missingCost > 0) {
      const note = el("div", "note", `有 ${missingCost} 个商品还没填进价（或重量），这次跳过。`);
      const fill = el("a", "", "去中控台填成本");
      fill.addEventListener("click", () => openSite("costs"));
      note.appendChild(fill);
      body.appendChild(note);
    }
    if (justSubmitted > 0) {
      body.appendChild(el("div", "note", `另有 ${justSubmitted} 个刚提交过，正等 Temu 处理，这次不重复提交。`));
    }

    const ready = Number(preview.readyCount || 0);
    footer.appendChild(button("取消", "ghost", closePanel));
    if (ready > 0) {
      footer.appendChild(button(`确认提交 ${ready} 个`, "primary", () => runSubmit()));
    } else {
      footer.appendChild(button("没有要提交的", "primary", closePanel));
    }
  }

  function showDone(result) {
    const counts = result.counts || {};
    const text = [`同意 ${counts.agree || 0} 个`, `重报 ${counts.reprice || 0} 个`, `拒绝 ${counts.reject || 0} 个`].join("，");
    const waiting = Number(result.waiting || 0);
    showState("核价已提交", waiting
      ? `${text}。还有 ${waiting} 个 Temu 还没确认，过一会儿再点一次一键核价看看。`
      : `${text}。重报的等平台给新价后，再点一次一键核价就行。`, [
      button("看核价数据", "ghost", () => openSite("pricing")),
    ]);
    footer.appendChild(button("完成", "primary", closePanel));
  }

  async function runPreview() {
    if (busy) return;
    busy = true;
    syncTabs();
    currentPreview = null;
    showLoading("正在读取待核价商品，按你的利润要求计算…");
    try {
      const response = await send({ type: "kuku-preview" });
      if (!response.ok) return showError(response);
      if (response.needsPage) return goThenContinue("pricing", response.pageUrl, "核价要在全球站做，正在打开，打开后自动接着读…");
      if (response.empty) {
        storeLabel.textContent = response.storeName || "";
        if (response.justSubmitted > 0) {
          return showState(`${response.justSubmitted} 个刚提交过，等 Temu 处理`, "Temu 要过一会儿才生效。为了不重复提交，半小时内不会再拿出来；之后还没变的会重新出现。");
        }
        setCount(0);
        return showState("现在没有待核价的商品", "平台有新的核价时，按钮上会显示数量。");
      }
      if (response.needsRule) {
        return showState("还没设置利润要求", "先打开中控台，在「规则设置」里填好每件至少赚多少，再回来点一键核价。", [
          button("打开中控台设置", "primary", () => openSite("rules")),
        ]);
      }
      const preview = response.preview || {};
      if (!(preview.rows || []).length && Number(preview.notOwnCount || 0) > 0) {
        storeLabel.textContent = preview.storeName || "";
        return showState("待核价的商品还没填进价", `这家店有 ${preview.notOwnCount} 个待核价，还没填进价，不处理。`, [
          button("去中控台填成本", "primary", () => openSite("costs")),
        ]);
      }
      showPreview(preview, response.justSubmitted);
    } finally {
      busy = false;
      syncTabs();
    }
  }

  async function runSubmit() {
    if (busy || !currentPreview) return;
    busy = true;
    syncTabs();
    showLoading("正在提交到 Temu，并核对 Temu 有没有收到，大约半分钟…");
    try {
      const response = await send({ type: "kuku-submit", previewFingerprint: currentPreview.fingerprint });
      if (!response.ok) return showError(response);
      showDone(response);
    } finally {
      busy = false;
      syncTabs();
    }
  }

  // ---- 报活动 ----
  function activityDate(value) {
    const number = Number(value);
    const time = Number.isFinite(number) && number > 0 ? (number < 1e12 ? number * 1000 : number) : Date.parse(String(value || ""));
    if (!Number.isFinite(time) || !time) return "";
    const date = new Date(time);
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function activityRowMeta(row) {
    if (row.status !== "enroll") return row.reason || "报不了";
    const parts = [`成本 ${range(row.cost)}`, `报 ${range(row.price)}`, `每件赚 ${range(row.profit)}`];
    if (row.raised) parts.push("建议价不够，按保底价报");
    return parts.join(" · ");
  }

  function selectedEnrollCount() {
    if (!activityPreview) return 0;
    return (activityPreview.activities || [])
      .filter((item) => checkedActivities.has(item.activityKey))
      .reduce((sum, item) => sum + Number(item.enroll || 0), 0);
  }

  function renderActivityFooter() {
    footer.replaceChildren();
    footer.appendChild(button("取消", "ghost", closePanel));
    const count = selectedEnrollCount();
    footer.appendChild(count > 0
      ? button(`确认报名 ${count} 个`, "primary", () => runActivitySubmit())
      : button(Number(activityPreview?.enrollCount || 0) > 0 ? "先勾要报的活动" : "没有能报的", "primary", closePanel));
  }

  function productLine(row) {
    const line = el("div", "row");
    if (row.imageUrl && /^https:\/\//i.test(row.imageUrl)) {
      const image = el("img");
      image.src = row.imageUrl;
      image.alt = "";
      image.loading = "lazy";
      image.referrerPolicy = "no-referrer";
      line.appendChild(image);
    } else {
      line.appendChild(el("div", "ph"));
    }
    const info = el("div", "info");
    info.appendChild(el("div", "name", row.productName || "未命名商品"));
    info.appendChild(el("div", "meta", activityRowMeta(row)));
    line.appendChild(info);
    line.appendChild(el("span", `tag ${row.status === "enroll" ? "enroll" : "blocked"}`, row.status === "enroll" ? "报名" : "不报"));
    return line;
  }

  function showActivityPreview(response) {
    const preview = response.preview;
    activityPreview = preview;
    checkedActivities.clear();
    for (const item of preview.activities || []) if (Number(item.enroll || 0) > 0) checkedActivities.add(item.activityKey);
    storeLabel.textContent = preview.storeName || "";
    body.replaceChildren();

    const rule = el("div", "rule");
    const formula = String(preview.rule?.costFormula || "进价");
    rule.appendChild(el("span", "", `${preview.rule?.ruleText || `报名价每件至少赚 ${money(preview.rule?.minProfit)}`}，成本 = ${formula}`));
    const change = el("a", "", "去中控台修改");
    change.addEventListener("click", () => openSite("rules"));
    rule.appendChild(change);
    body.appendChild(rule);

    const chips = el("div", "chips three");
    for (const [key, label, value] of [
      ["enroll", "能报", preview.enrollCount],
      ["blocked", "报不了", preview.blockedCount],
      ["skip", "已报过", preview.enrolledCount],
    ]) {
      const chip = el("div", `chip ${key}`);
      chip.appendChild(el("strong", "", String(value || 0)));
      chip.appendChild(el("span", "", label));
      chips.appendChild(chip);
    }
    body.appendChild(chips);

    const rowsByActivity = new Map();
    for (const row of preview.rows || []) {
      if (!rowsByActivity.has(row.activityKey)) rowsByActivity.set(row.activityKey, []);
      rowsByActivity.get(row.activityKey).push(row);
    }
    for (const item of preview.activities || []) {
      const box = el("div", "act");
      const head = el("label", "act-head");
      const check = el("input");
      check.type = "checkbox";
      check.checked = checkedActivities.has(item.activityKey);
      check.disabled = !Number(item.enroll || 0);
      check.addEventListener("change", () => {
        if (check.checked) checkedActivities.add(item.activityKey);
        else checkedActivities.delete(item.activityKey);
        renderActivityFooter();
      });
      head.appendChild(check);
      head.appendChild(el("span", "title", item.activityName || "未命名活动"));
      const end = activityDate(item.endTime);
      head.appendChild(el("span", "sub", `能报 ${item.enroll || 0} · 报不了 ${item.blocked || 0}${end ? ` · ${end}结束` : ""}`));
      box.appendChild(head);
      const list = el("div", "rows");
      const rows = (rowsByActivity.get(item.activityKey) || []).sort((a, b) => (a.status === "enroll" ? 0 : 1) - (b.status === "enroll" ? 0 : 1));
      for (const row of rows.slice(0, 30)) list.appendChild(productLine(row));
      if (rows.length > 30) list.appendChild(el("div", "more", `还有 ${rows.length - 30} 个没列出来`));
      box.appendChild(list);
      body.appendChild(box);
    }
    if (preview.needShop) {
      const tip = el("div", "note", "店铺数据超过一天没读，分不出哪些是新品，怕报错，先都不报。");
      const go = el("a", "", "先同步店铺数据");
      go.addEventListener("click", () => openPanel("shop"));
      tip.appendChild(go);
      body.appendChild(tip);
    }
    if (preview.newCount) body.appendChild(el("div", "note", `${preview.newCount} 次是上架不满 ${preview.rule?.newDays} 天的新品，按你的规则先不报。`));
    if (Number(preview.notOwnCount || 0) > 0) {
      body.appendChild(el("div", "note", `另有 ${preview.notOwnCount} 次是没登记成本的商品，不报。`));
    }
    if ((response.readErrors || []).length) {
      body.appendChild(el("div", "note", `有 ${response.readErrors.length} 个活动没读出来，这次先不报：${response.readErrors.slice(0, 2).join("；")}`));
    }
    body.appendChild(el("div", "note", "只报勾上的活动；报不了的这次不动。一次报名后活动结束前不会再重复报。"));
    renderActivityFooter();
  }

  function showActivityDone(result) {
    const counts = result.counts || {};
    const parts = [`报上 ${counts.success || 0} 个`];
    if (counts.ineligible) parts.push(`不符合活动条件 ${counts.ineligible} 个`);
    if (counts.failed) parts.push(`失败 ${counts.failed} 个`);
    if (counts.unverified) parts.push(`Temu 没确认 ${counts.unverified} 个`);
    const notes = [];
    if (counts.unverified) notes.push("没确认的先别重复报，到 Temu 活动页看一下");
    if (result.stopReason) notes.push(`中途停下了：${result.stopReason}${result.notSentBatches ? `，还有 ${result.notSentBatches} 批没报，下次点“报活动”会重新列出来` : ""}`);
    if ((result.errors || []).length) notes.push(`失败原因：${result.errors.join("；")}`);
    showState(counts.success ? "报名已提交" : "这次没报上", `${parts.join("，")}。${notes.join("。")}`, [
      button("看报名记录", "ghost", () => openSite("activity")),
    ]);
    footer.appendChild(button("完成", "primary", closePanel));
  }

  async function runActivityPreview() {
    if (busy) return;
    busy = true;
    syncTabs();
    activityPreview = null;
    showLoading("正在读取这家店能报的活动…");
    try {
      const response = await send({ type: "kuku-activity-preview" });
      if (!response.ok) return showError(response);
      if (response.needsActivityPage) return goThenContinue("activity", response.activityPageUrl, "正在打开「营销活动」页面，打开后自动接着读…");
      if (response.empty) {
        storeLabel.textContent = response.storeName || "";
        return showState("现在没有能报的活动", "Temu 有新活动时再来点一下。");
      }
      if (response.needsRule) {
        return showState("还没设置报活动的利润要求", "先打开中控台，在「规则设置」的「报活动」里填好每件至少赚多少，再回来点报活动。", [
          button("打开中控台设置", "primary", () => openSite("rules")),
        ]);
      }
      const preview = response.preview || {};
      if (!(preview.rows || []).length) {
        storeLabel.textContent = preview.storeName || "";
        const parts = [];
        if (preview.enrolledCount) parts.push(`${preview.enrolledCount} 次已经报过`);
        if (preview.notOwnCount) parts.push(`${preview.notOwnCount} 次是没登记成本的商品`);
        return showState("没有要报的商品", parts.length ? `能报的里面，${parts.join("，")}。` : "Temu 这次没给可报名的商品。");
      }
      showActivityPreview(response);
    } finally {
      busy = false;
      syncTabs();
    }
  }

  async function runActivitySubmit() {
    if (busy || !activityPreview) return;
    const count = selectedEnrollCount();
    if (!count) return;
    busy = true;
    syncTabs();
    showLoading(`正在报名 ${count} 个商品，每批之间等 5 秒…`);
    try {
      const response = await send({
        type: "kuku-activity-submit",
        previewFingerprint: activityPreview.fingerprint,
        activityKeys: [...checkedActivities],
      });
      if (!response.ok) return showError(response);
      showActivityDone(response);
    } finally {
      busy = false;
      syncTabs();
    }
  }

  // ---- 流量加速 ----
  let flowPreview = null;
  const checkedFlowRows = new Set();

  function flowRowMeta(row) {
    if (row.status !== "boost") return row.reason || "不开";
    return [`现在 ${range(row.current)}`, `加速后 ${range(row.tier)}`, `成本 ${range(row.cost)}`, `每件赚 ${range(row.profit)}`].join(" · ");
  }

  function renderFlowFooter() {
    footer.replaceChildren();
    footer.appendChild(button("取消", "ghost", closePanel));
    const count = checkedFlowRows.size;
    footer.appendChild(count > 0
      ? button(`确认开启 ${count} 个`, "primary", () => runFlowSubmit())
      : button(Number(flowPreview?.boostCount || 0) > 0 ? "先勾要开的商品" : "没有能开的", "primary", closePanel));
  }

  function showFlowPreview(preview) {
    flowPreview = preview;
    checkedFlowRows.clear();
    for (const row of preview.rows || []) if (row.status === "boost") checkedFlowRows.add(row.id);
    storeLabel.textContent = preview.storeName || "";
    body.replaceChildren();
    const rule = el("div", "rule");
    rule.appendChild(el("span", "", `${preview.rule?.levelName || "流量加速"} ${preview.rule?.days || ""} 天，加速后供货价每件至少赚 ${money(preview.rule?.minProfit)}，成本 = ${preview.rule?.costFormula || "进价"}`));
    const change = el("a", "", "去中控台修改");
    change.addEventListener("click", () => openSite("rules"));
    rule.appendChild(change);
    body.appendChild(rule);
    const chips = el("div", "chips three");
    for (const [key, label, value] of [["boost", "能开", preview.boostCount], ["blocked", "不开", preview.blockedCount], ["skip", "没填进价", preview.notOwnCount]]) {
      const chip = el("div", `chip ${key}`);
      chip.appendChild(el("strong", "", String(value || 0)));
      chip.appendChild(el("span", "", label));
      chips.appendChild(chip);
    }
    body.appendChild(chips);
    const list = el("div", "rows");
    for (const row of (preview.rows || []).slice(0, 300)) {
      const line = el("div", "row");
      if (row.status === "boost") {
        const check = el("input", "row-check");
        check.type = "checkbox";
        check.checked = true;
        check.setAttribute("aria-label", `开启 ${row.productName || "这个商品"}`);
        check.addEventListener("change", () => {
          if (check.checked) checkedFlowRows.add(row.id);
          else checkedFlowRows.delete(row.id);
          renderFlowFooter();
        });
        line.appendChild(check);
      }
      if (row.imageUrl && /^https:\/\//i.test(row.imageUrl)) {
        const image = el("img");
        image.src = row.imageUrl;
        image.alt = "";
        image.loading = "lazy";
        image.referrerPolicy = "no-referrer";
        line.appendChild(image);
      } else {
        line.appendChild(el("div", "ph"));
      }
      const info = el("div", "info");
      info.appendChild(el("div", "name", `${row.productName || "未命名商品"}${row.siteName ? `（${row.siteName}）` : ""}`));
      info.appendChild(el("div", "meta", flowRowMeta(row)));
      line.appendChild(info);
      line.appendChild(el("span", `tag ${row.status === "boost" ? "boost" : "blocked"}`, row.status === "boost" ? "开" : "不开"));
      list.appendChild(line);
    }
    if ((preview.rows || []).length > 300) list.appendChild(el("div", "more", `还有 ${preview.rows.length - 300} 个没列出来`));
    body.appendChild(list);
    if (preview.newCount) body.appendChild(el("div", "note", `另有 ${preview.newCount} 个是上架不满 ${preview.rule?.newDays} 天的新品，按你的规则先不开。`));
    body.appendChild(el("div", "note", "开流量加速会把供货价降到档位价。每个商品开之前会再读一次档位价，低于保底价就不开。"));
    renderFlowFooter();
  }

  function showFlowDone(result) {
    const counts = result.counts || {};
    const parts = [`开了 ${counts.success || 0} 个`];
    if (counts.blocked) parts.push(`开之前价变了没开 ${counts.blocked} 个`);
    if (counts.failed) parts.push(`失败 ${counts.failed} 个`);
    if (counts.unverified) parts.push(`Temu 没确认 ${counts.unverified} 个`);
    const notes = [];
    if (counts.unverified) notes.push("没确认的先别重复开，到 Temu 商品流量页看一下");
    if (result.stopReason) notes.push(`中途停下了：${result.stopReason}${result.notSent ? `，还有 ${result.notSent} 个没开，下次点“流量加速”会重新列出来` : ""}`);
    if ((result.errors || []).length) notes.push(`失败原因：${result.errors.join("；")}`);
    showState(counts.success ? "流量加速已开启" : "这次没开上", `${parts.join("，")}。${notes.join("。")}`, [
      button("看加速记录", "ghost", () => openSite("flow")),
    ]);
    footer.appendChild(button("完成", "primary", closePanel));
  }

  async function runFlowPreview() {
    if (busy) return;
    busy = true;
    syncTabs();
    flowPreview = null;
    showLoading("正在读取商品流量列表…");
    try {
      const response = await send({ type: "kuku-flow-preview" });
      if (!response.ok) return showError(response);
      if (response.needsFlowPage) return goThenContinue("flow", response.flowPageUrl, "正在打开「商品流量」页面，打开后自动接着读…");
      if (response.needsRule) {
        return showState("还没设置流量加速", "先打开中控台，在「规则设置」的「流量加速」里填好每件至少赚多少，再回来点流量加速。", [
          button("打开中控台设置", "primary", () => openSite("rules")),
        ]);
      }
      if (response.empty) {
        storeLabel.textContent = response.storeName || "";
        const parts = [];
        if (response.heldCount) parts.push(`${response.heldCount} 个最近开过`);
        if (response.notOwnCount) parts.push(`${response.notOwnCount} 个还没填进价`);
        if (response.newCount) parts.push(`${response.newCount} 个是新品，按你的规则先不开`);
        return showState("没有要开流量加速的商品", parts.length ? `没在加速的商品里，${parts.join("，")}。` : "商品都已经在加速了，或者列表是空的。");
      }
      showFlowPreview(response.preview || {});
    } finally {
      busy = false;
      syncTabs();
    }
  }

  async function runFlowSubmit() {
    if (busy || !flowPreview || !checkedFlowRows.size) return;
    busy = true;
    syncTabs();
    showLoading(`正在开启 ${checkedFlowRows.size} 个商品的流量加速…`);
    try {
      const response = await send({ type: "kuku-flow-submit", previewFingerprint: flowPreview.fingerprint, rowIds: [...checkedFlowRows] });
      if (!response.ok) return showError(response);
      showFlowDone(response);
    } finally {
      busy = false;
      syncTabs();
    }
  }

  // ---- 同步售后：只读不改，读完存在本地，在中控台「售后」里看。----
  async function runAfterSalesSync() {
    if (busy) return;
    busy = true;
    syncTabs();
    showLoading("正在读 Temu 售后…");
    try {
      const response = await send({ type: "kuku-after-sales-sync" });
      if (!response.ok) return showError(response);
      if (response.needsPage) return goThenContinue("afterSales", response.pageUrl, "正在打开「退货退款」页面，打开后自动接着读…");
      storeLabel.textContent = response.storeName || "";
      if (response.empty) return showState("这家店没有售后单", "Temu 退货退款列表是空的。");
      const parts = [`近 90 天 ${response.total} 张售后单已同步`];
      if (response.pending) parts.push(`${response.pending} 张等你处理，要去 Temu 处理`);
      if (response.detailLeft) parts.push(`${response.detailLeft} 张的退款金额这次没读完，下次同步接着读`);
      showState("售后同步好了", `${parts.join("；")}。`, [
        button("去中控台看售后", "primary", () => openSite("afterSales")),
      ]);
    } finally {
      busy = false;
      syncTabs();
    }
  }

  // ---- 同步店铺数据：只读，读完说清楚哪几类商品要管。----
  async function runShopSync() {
    if (busy) return;
    busy = true;
    syncTabs();
    showLoading("正在读店铺数据…");
    try {
      const response = await send({ type: "kuku-shop-sync" });
      if (!response.ok) return showError(response);
      if (response.needsPage) return goThenContinue("shop", response.pageUrl, "正在打开「商品流量」页面，打开后自动接着读…");
      storeLabel.textContent = response.storeName || "";
      if (response.empty) return showState("这家店还没有商品流量", "Temu 商品流量列表是空的。");
      const focus = response.focus || {};
      const parts = [
        focus.noOrder && `${focus.noOrder} 个有点击没出单`,
        focus.fall && `${focus.fall} 个曝光掉了一半以上`,
        focus.limited && `${focus.limited} 个被限流`,
      ].filter(Boolean);
      showState("店铺数据同步好了", `${response.saved} 个商品，近 7 天出 ${response.orders} 单。${parts.length ? `该看看的：${parts.join("，")}。` : ""}${response.missed?.length ? `${response.missed.join("、")}的数这次没读到，过几分钟再同步一次。` : ""}`, [
        button("去中控台看看板", "primary", () => openSite("")),
      ]);
    } finally {
      busy = false;
      syncTabs();
    }
  }

  // ---- 一键自动运营：后台插件依次跑四步，这里只显示进度和结果（跳页后新页面接着显示）。----
  const AUTO_STEPS = ["店铺数据", "核价", "报活动", "流量加速"];
  function showAutoProgress(text, results = []) {
    body.replaceChildren();
    footer.replaceChildren();
    const list = el("ul", "steps");
    AUTO_STEPS.forEach((name, index) => {
      const result = results.find((item) => item.name === name);
      const running = !result && index === results.filter((item) => AUTO_STEPS.includes(item.name)).length;
      const li = el("li", result ? result.status : running ? "run" : "");
      li.appendChild(el("span", "dot", result ? (result.status === "done" ? "✓" : result.status === "fail" ? "!" : "–") : String(index + 1)));
      const txt = el("div");
      txt.appendChild(el("b", "", name));
      txt.appendChild(el("small", running ? "loading-text" : "", result ? result.text : running ? (text || "正在做…") : "等前面做完"));
      li.appendChild(txt);
      list.appendChild(li);
    });
    body.appendChild(list);
    body.appendChild(el("div", "note", "全自动：按你在中控台设好的规则直接提交，不用确认。做的时候插件会自己换页面，别关这个标签页。"));
    footer.appendChild(button("停下", "ghost", () => { send({ type: "kuku-auto-stop" }); footer.replaceChildren(el("div", "note", "当前这一步做完就停")); }));
  }

  function showAutoDone(results) {
    busy = false;
    syncTabs();
    showAutoProgress("", results);
    footer.replaceChildren();
    const extra = results.find((item) => !AUTO_STEPS.includes(item.name));
    if (extra) body.appendChild(el("div", "note", extra.text));
    footer.appendChild(button("打开中控台看看板", "ghost", () => openSite("")));
    footer.appendChild(button("完成", "primary", () => { send({ type: "kuku-auto-ack" }); closePanel(); }));
  }

  async function runAuto() {
    if (busy) return;
    busy = true;
    syncTabs();
    showAutoProgress("准备开始…");
    const response = await send({ type: "kuku-auto-run" });
    if (response.ok) return showAutoDone(response.results || []);
    busy = false;
    syncTabs();
    if (/已经在跑/.test(response.error || "")) return resumeAuto();
    showError(response);
  }

  async function resumeAuto() {
    const status = await send({ type: "kuku-auto-status" });
    if (!status.ok || (!status.running && !status.done)) return false;
    mode = "auto";
    panelTitle.textContent = "一键自动运营";
    wrap.classList.add("open");
    syncTabs();
    if (status.running) {
      busy = true;
      syncTabs();
      showAutoProgress(status.text, status.results);
    } else {
      showAutoDone(status.results || []);
    }
    return true;
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "kuku-auto-done" && mode === "auto") showAutoDone(message.results || []);
  });

  // 报活动、流量加速只能在各自的 Temu 页面上读，点了自动跳过去接着做。
  async function goThenContinue(nextMode, url, text) {
    showLoading(text);
    const response = await send({ type: "kuku-go", mode: nextMode, url });
    if (!response.ok) showError(response);
  }

  function syncTabs() {
    for (const tab of root.querySelectorAll(".tab")) {
      tab.classList.toggle("active", tab.dataset.mode === mode);
      tab.disabled = busy && tab.dataset.mode !== mode;
    }
  }

  function openPanel(nextMode = "pricing") {
    wrap.classList.remove("menu-open");
    if (busy) {
      wrap.classList.add("open");
      return;
    }
    mode = nextMode;
    panelTitle.textContent = mode === "auto" ? "一键自动运营" : mode === "activity" ? "报活动" : mode === "flow" ? "流量加速" : mode === "shop" ? "同步店铺数据" : mode === "afterSales" ? "同步售后" : "一键核价";
    storeLabel.textContent = "";
    wrap.classList.add("open");
    syncTabs();
    if (mode === "auto") runAuto();
    else if (mode === "activity") runActivityPreview();
    else if (mode === "flow") runFlowPreview();
    else if (mode === "shop") runShopSync();
    else if (mode === "afterSales") runAfterSalesSync();
    else runPreview();
  }

  // 从侧栏「去 Temu 运营」过来的：只展开菜单，什么都不开始做。正在做事时把进度小窗露出来。
  function openMenu() {
    wrap.classList.toggle("open", busy);
    wrap.classList.toggle("menu-open", !busy);
  }
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type !== "kuku-open-menu") return;
    openMenu();
    sendResponse({ ok: true });
  });

  function closePanel() {
    if (busy) return;
    wrap.classList.remove("open");
  }

  launcher.addEventListener("click", (event) => {
    event.stopPropagation();
    if (wrap.classList.contains("open")) {
      if (!busy) wrap.classList.remove("open");
      return;
    }
    wrap.classList.toggle("menu-open");
  });
  for (const item of root.querySelectorAll(".item")) item.addEventListener("click", () => openPanel(item.dataset.mode));
  for (const tab of root.querySelectorAll(".tab")) tab.addEventListener("click", () => { if (!busy && tab.dataset.mode !== mode) openPanel(tab.dataset.mode); });
  document.addEventListener("click", () => wrap.classList.remove("menu-open"));
  host.addEventListener("click", (event) => event.stopPropagation());
  $(".close").addEventListener("click", closePanel);
  $(".mask").addEventListener("click", closePanel);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && wrap.classList.contains("open")) closePanel();
  });

  async function refreshCount() {
    if (document.visibilityState !== "visible") return;
    const response = await send({ type: "kuku-count" });
    if (response.ok) setCount(response.total);
  }
  setTimeout(refreshCount, 2500);

  // 刚才在别的页面点了报活动或流量加速、插件自动跳过来的：页面加载好后自动接着做。
  resumeAuto().then((resumed) => resumed ? null : send({ type: "kuku-take-pending" })).then((response) => {
    if (!response) return;
    if (!response.ok || !response.mode) return;
    if (response.mode === "menu") return openMenu();
    setTimeout(() => openPanel(response.mode), ["flow", "shop", "afterSales"].includes(response.mode) ? 2500 : 1200);
  });
  setInterval(refreshCount, COUNT_REFRESH_MS);
})();
