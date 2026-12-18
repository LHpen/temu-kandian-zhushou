// 每天自动备份：把全部数据存成一个文件，放到这台电脑「下载/看店助手备份」里，只留最近 7 份自动备份。
// 文件内容和中控台「从备份恢复」认的是同一种。后台脚本里造不出文件地址，借一个看不见的页面（backup-page.html）来造。
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.OpsBackup = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const STATE_KEY = "ops.backup";
  const ALARM = "ops-daily-backup";
  const FOLDER = "看店助手备份";
  const KEEP = 7;
  const SAVE_TIMEOUT_MS = 60 * 1000;

  const pad = (value) => String(value).padStart(2, "0");
  const localDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const filled = (value) => Boolean(value && typeof value === "object" && Object.keys(value).length);

  function createBackup({ chrome, engine, now = () => new Date() }) {
    let running = null;
    const loadState = async () => (await chrome.storage.local.get(STATE_KEY))[STATE_KEY] || {};
    const saveState = (state) => chrome.storage.local.set({ [STATE_KEY]: state });

    // 等文件真的存好；存到一半断了或者用户点了取消都算没成。
    function waitSaved(id) {
      return new Promise((resolve, reject) => {
        let timer = null;
        const settle = (done, value) => { clearTimeout(timer); chrome.downloads.onChanged.removeListener(onChanged); done(value); };
        const check = (state, error) => {
          if (state === "complete") settle(resolve);
          else if (state === "interrupted") settle(reject, Object.assign(new Error(/^USER_/.test(error || "") ? "保存被取消了" : "文件没存下来，看看硬盘是不是满了"), { canceled: /^USER_/.test(error || "") }));
        };
        const onChanged = (delta) => { if (delta.id === id) check(delta.state?.current, delta.error?.current); };
        chrome.downloads.onChanged.addListener(onChanged);
        timer = setTimeout(() => settle(reject, new Error("保存文件太久没动静")), SAVE_TIMEOUT_MS);
        // 小文件可能在开始听之前就存完了。
        chrome.downloads.search({ id }).then(([item]) => { if (item) check(item.state, item.error); }, () => {});
      });
    }

    async function saveFile(text, filename) {
      await chrome.offscreen.createDocument({ url: "backup-page.html", reasons: ["BLOBS"], justification: "把备份内容变成可以保存的文件" }).catch((error) => {
        if (!/single offscreen/i.test(String(error?.message))) throw error;
      });
      try {
        const made = await chrome.runtime.sendMessage({ type: "ops-backup-blob", text });
        if (!made?.url) throw new Error("备份文件没生成");
        // 重名就另存一份，绝不盖掉以前的备份。
        const id = await chrome.downloads.download({ url: made.url, filename, conflictAction: "uniquify", saveAs: false });
        await waitSaved(id);
        return id;
      } finally {
        await chrome.offscreen.closeDocument().catch(() => {});
      }
    }

    // 只删自己以前自动存的：编号记在账上，再核对确实是本插件存进备份文件夹的。
    async function dropOld(files) {
      const keep = files.slice(0, KEEP);
      for (const file of files.slice(KEEP)) {
        const [item] = await chrome.downloads.search({ id: file.id }).catch(() => []);
        if (!item || item.byExtensionId !== chrome.runtime.id || !String(item.filename).includes(FOLDER)) continue;
        if (item.exists !== false) await chrome.downloads.removeFile(file.id).catch(() => {});
        await chrome.downloads.erase({ id: file.id }).catch(() => {});
      }
      return keep;
    }

    async function run(manual) {
      const state = await loadState();
      const day = localDay(now());
      if (!manual && state.triedDay === day) return state;
      const file = await engine.call("data.export");
      // 刚装上、什么都还没有，不存空文件。
      if (!["rules", "catalog", "shop", "afterSales"].some((name) => filled(file.data[name]))) {
        if (manual) throw new Error("还没有数据，不用备份");
        return state;
      }
      try {
        const id = await saveFile(JSON.stringify(file), `${FOLDER}/看店助手备份-${day}.json`);
        const files = manual ? state.files || [] : await dropOld([{ id, day }, ...(state.files || [])]);
        const next = { ...state, at: now().toISOString(), lastId: id, triedDay: day, files, error: "" };
        await saveState(next);
        return next;
      } catch (error) {
        // 用户自己点了取消，今天就不再弹；别的原因一小时后再试。
        await saveState({ ...state, error: error.message, ...(error.canceled ? { triedDay: day } : {}) });
        throw error;
      }
    }

    function backup(manual = false) {
      running ??= run(manual).finally(() => { running = null; });
      return running;
    }

    // 每小时看一眼今天备份过没有；浏览器没开的日子就等下次打开。
    function start() {
      chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === ALARM) backup().catch(() => {}); });
      chrome.alarms.get(ALARM).then((alarm) => { if (!alarm) return chrome.alarms.create(ALARM, { delayInMinutes: 1, periodInMinutes: 60 }); }).catch(() => {});
    }

    return { backup, start };
  }

  return { STATE_KEY, FOLDER, KEEP, createBackup };
});
