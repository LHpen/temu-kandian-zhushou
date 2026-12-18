const test = require("node:test");
const assert = require("node:assert/strict");
const { createBackup, KEEP } = require("../extension/backup.js");

// 假的浏览器：下载立刻成功（或按 fail 断掉），记下存了什么、删了什么。
function fakeChrome() {
  const store = {}; const items = []; const removed = [];
  const self = {
    fail: "", items, removed, store,
    runtime: { id: "me", sendMessage: async ({ text }) => ({ url: `blob:${text.length}` }) },
    storage: { local: { get: async (key) => ({ [key]: store[key] }), set: async (patch) => { Object.assign(store, structuredClone(patch)); } } },
    offscreen: { createDocument: async () => {}, closeDocument: async () => {} },
    downloads: {
      onChanged: { addListener() {}, removeListener() {} },
      download: async (options) => { items.push({ id: items.length + 1, byExtensionId: "me", filename: `/下载/${options.filename}`, state: self.fail ? "interrupted" : "complete", error: self.fail, options }); return items.length; },
      search: async ({ id }) => items.filter((item) => item.id === id),
      removeFile: async (id) => { removed.push(id); },
      erase: async () => {},
    },
  };
  return self;
}
const engineWith = (data) => ({ call: async () => ({ app: "temu-ops-free", data }) });

test("每天只自动备份一次，只留最近 7 份自动的，手动存的不删", async () => {
  const chrome = fakeChrome();
  let day = 1;
  const backups = createBackup({ chrome, engine: engineWith({ rules: { pricing: {} } }), now: () => new Date(2026, 11, day, 9) });
  await Promise.all([backups.backup(), backups.backup()]);
  await backups.backup();
  assert.equal(chrome.items.length, 1);
  assert.equal(chrome.items[0].options.filename, "看店助手备份/看店助手备份-2026-12-01.json");
  assert.equal(chrome.items[0].options.conflictAction, "uniquify");
  await backups.backup(true); // 第 2 个文件是手动的
  for (day = 2; day <= KEEP + 2; day += 1) await backups.backup();
  assert.deepEqual(chrome.removed, [1, 3]);
  assert.equal(chrome.store["ops.backup"].files.length, KEEP);
});

test("没数据不存空文件；存失败记下原因、下次再试；用户取消了当天不再弹", async () => {
  const empty = fakeChrome();
  await createBackup({ chrome: empty, engine: engineWith({ rules: {}, catalog: {}, shop: {}, afterSales: {}, meta: { a: 1 } }) }).backup();
  assert.equal(empty.items.length, 0);

  const chrome = fakeChrome();
  const backups = createBackup({ chrome, engine: engineWith({ catalog: { a: 1 } }) });
  chrome.fail = "FILE_NO_SPACE";
  await assert.rejects(backups.backup(), /硬盘/);
  assert.match(chrome.store["ops.backup"].error, /硬盘/);
  chrome.fail = "USER_CANCELED";
  await assert.rejects(backups.backup(), /取消/);
  chrome.fail = "";
  await backups.backup();
  assert.equal(chrome.items.length, 2);
  await backups.backup(true);
  assert.equal(chrome.store["ops.backup"].error, "");
});
