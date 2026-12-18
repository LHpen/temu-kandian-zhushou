import { useSyncExternalStore } from "react";
import { call } from "../api";
import type { Picked } from "./ProductPicker";
import { AskError, ask, chartLines, compare, type Chart, type Message } from "../ask";

// 聊天记录放在页面外面：去填密钥再回来还在；关掉侧栏就没了。
// by：插件自己答的是哪一问，没有就是问 DeepSeek 的；about：问的是哪几个商品。
export type Turn = { question: string; answer: string; charts: Chart[]; looked: string[]; state: "asking" | "done" | "stopped" | "failed"; by?: string; about?: Picked[]; error?: string; needKey?: boolean };
export type AskScope = { period: string; mallId: string; store?: string; text: string; keys?: string[] };
// notes：插件自己答的那几问 DeepSeek 没见过，下次问它时一起带上，它才接得住「第一个怎么改」。
let chat: { turns: Turn[]; history: Message[]; notes: string[]; stop: AbortController | null } = { turns: [], history: [], notes: [], stop: null };
const listeners = new Set<() => void>();
const setChat = (patch: Partial<typeof chat>) => { chat = { ...chat, ...patch }; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useChat = () => useSyncExternalStore(subscribe, () => chat);
const patchLast = (patch: Partial<Turn>) => setChat({ turns: chat.turns.map((turn, index) => (index === chat.turns.length - 1 ? { ...turn, ...patch } : turn)) });

// 给了 by 就是现成问题，插件自己答，不用密钥。
export async function send(question: string, scope: AskScope, { key = "", by, about }: { key?: string; by?: string; about?: Picked[] }) {
  if (chat.stop) return;
  const stop = new AbortController();
  setChat({ stop, turns: [...chat.turns, { question, answer: "", charts: [], looked: [], state: "asking", by, about }] });
  // 点了停止或新对话以后，迟到的回答不能再写进来。
  const mine = () => chat.stop === stop;
  try {
    if (by) {
      const { answer, charts } = await compare(call, by, scope);
      if (!mine()) return;
      patchLast({ answer, charts, state: "done" });
      const rows = charts.flatMap(chartLines);
      setChat({ stop: null, notes: [...chat.notes, [`（${scope.text}）问：${question}`, `答：${answer}`, ...rows].join("\n")] });
      return;
    }
    const notes = chat.notes.length ? `插件刚才已经给我看过这些：\n${chat.notes.join("\n\n")}\n\n现在我问：` : "";
    const result = await ask({
      key, question: notes + question, call, scope, history: chat.history, signal: stop.signal,
      onText: (answer) => { if (mine()) patchLast({ answer }); },
      onLook: (what) => { const last = chat.turns.at(-1); if (mine() && last && !last.looked.includes(what)) patchLast({ looked: [...last.looked, what] }); },
      onChart: (chart) => { const last = chat.turns.at(-1); if (mine() && last && !last.charts.some((item) => item.title === chart.title)) patchLast({ charts: [...last.charts, chart] }); },
    });
    if (!mine()) return;
    patchLast({ answer: result.answer, state: "done" });
    setChat({ history: result.history, notes: [], stop: null });
  } catch (error: any) {
    if (!mine()) return;
    patchLast({ state: "failed", error: error instanceof AskError ? error.message : "出错了，再问一次", needKey: error instanceof AskError && error.code === "key" });
    setChat({ stop: null });
  }
}
export function stopAsking() {
  const { stop } = chat;
  if (!stop) return;
  patchLast({ state: "stopped" });
  setChat({ stop: null });
  stop.abort();
}
export function newChat() {
  const { stop } = chat;
  setChat({ turns: [], history: [], notes: [], stop: null });
  stop?.abort();
}
