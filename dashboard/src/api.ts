// 中控台调插件后台的本地引擎。在插件里走 chrome.runtime；本地开发（vite）时在页面里起一个内存引擎，带演示数据。

type Engine = { call: (path: string, body?: unknown) => Promise<Record<string, unknown>> };

declare global {
  interface Window {
    OpsEngine?: { createEngine: (storage: unknown) => Engine; memoryStorage: () => unknown };
  }
}

const inExtension = typeof chrome !== "undefined" && Boolean(chrome.runtime?.id);
let devEngine: Promise<Engine> | null = null;

function loadScript(src: string) {
  return new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`载入 ${src} 失败`));
    document.head.appendChild(script);
  });
}

async function startDevEngine(): Promise<Engine> {
  for (const name of ["shim", "pricing", "activity", "flow", "after-sales", "shop", "engine"]) await loadScript(`/core/${name}.js`);
  const engine = window.OpsEngine!.createEngine(window.OpsEngine!.memoryStorage());
  if (import.meta.env.DEV && !location.search.includes("empty")) {
    const { seedDemo } = await import("./demo");
    await seedDemo(engine);
  }
  return engine;
}

export async function call<T = any>(path: string, body: unknown = {}): Promise<T> {
  if (!inExtension) {
    devEngine ??= startDevEngine();
    const result = await (await devEngine).call(path, body);
    return result as T;
  }
  const response = await chrome.runtime.sendMessage({ type: "ops-dashboard", path, body });
  if (!response?.ok) throw new Error(response?.error || "出错了，请重试");
  return response.data as T;
}

// 开 Temu 商品流量页并自动同步店铺数据。本地预览里没有插件，什么都不做。
export async function startShopSync() {
  if (!inExtension) return;
  const response = await chrome.runtime.sendMessage({ type: "ops-shop-sync" });
  if (!response?.ok) throw new Error(response?.error || "没打开 Temu，请重试");
}

// 打开 Temu 卖家后台并展开「运营」菜单。本地预览里没有插件，返回 false。
export async function openTemu(): Promise<boolean> {
  if (!inExtension) return false;
  const response = await chrome.runtime.sendMessage({ type: "ops-open-temu" });
  if (!response?.ok) throw new Error(response?.error || "没打开 Temu，请重试");
  return true;
}

// 最近一次「一键自动运营」跑成什么样。
export type AutoRun = { running?: boolean; broken?: boolean; text?: string; at: number; results: Array<{ name: string; status: "done" | "skip" | "fail"; text: string }> };
export async function readAutoRun(): Promise<AutoRun | null> {
  if (!inExtension) return location.search.includes("empty") ? null : { at: Date.now(), results: [{ name: "核价", status: "done", text: "" }, { name: "报活动", status: "done", text: "" }, { name: "流量加速", status: "done", text: "" }, { name: "店铺数据", status: "done", text: "" }] };
  const response = await chrome.runtime.sendMessage({ type: "ops-auto-state" });
  if (!response?.ok) throw new Error(response?.error || "没读到自动运营的情况");
  return response.data;
}

// 从侧栏打开大页面的某一页。
export async function openDashboard(tab = "") {
  if (!inExtension) { window.open(`dashboard.html#${tab}`, "ops-dashboard"); return; }
  await chrome.runtime.sendMessage({ type: "ops-open-dashboard", tab });
}

// 插件存的数据变了就通知一声（一次操作会连着存好几回，停下来半秒后只报一次）。
export function onDataChange(listener: () => void) {
  if (!inExtension) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const names = ["ops.shop", "ops.catalog", "ops.rules", "ops.afterSales", "ops.pricing", "ops.activity", "ops.flow", "ops.autoRun"];
  const onChange = (changes: object) => {
    if (!names.some((name) => name in changes)) return;
    clearTimeout(timer);
    timer = setTimeout(listener, 500);
  };
  chrome.storage.local.onChanged.addListener(onChange);
  return () => { clearTimeout(timer); chrome.storage.local.onChanged.removeListener(onChange); };
}

// 自动备份的情况：后台每次备份完记在插件存储里。
export type BackupState = { at?: string; lastId?: number; error?: string };
export async function readBackup(): Promise<BackupState> {
  if (!inExtension) return { at: new Date().toISOString(), lastId: 1 };
  return (await chrome.storage.local.get("ops.backup"))["ops.backup"] || {};
}
export async function backupNow() {
  if (!inExtension) return;
  const response = await chrome.runtime.sendMessage({ type: "ops-backup-now" });
  if (!response?.ok) throw new Error(response?.error || "没备份成，请重试");
}
export function openBackupFolder(id: number) {
  if (inExtension) chrome.downloads.show(id);
}

// 问数据用的 DeepSeek 密钥。单独存一格，不归引擎管，所以不会进备份文件。
let devAiKey = "";
export async function readAiKey(): Promise<string> {
  if (!inExtension) return devAiKey;
  const stored = (await chrome.storage.local.get("ops.ai"))["ops.ai"] as { key?: string } | undefined;
  return stored?.key || "";
}
export async function saveAiKey(key: string) {
  if (!inExtension) { devAiKey = key; return; }
  if (key) await chrome.storage.local.set({ "ops.ai": { key } });
  else await chrome.storage.local.remove("ops.ai");
}

export const isDev = !inExtension;
