import { useState } from "react";
import { saveAiKey } from "../api";
import { AskError, checkKey } from "../ask";
import { Button, Card, Field, useToast } from "../ui";

// 接 DeepSeek：粉丝填自己的密钥。
export function KeySetup({ current, question, onDone, onCancel }: { current: string; question: string; onDone: (key: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const toast = useToast();
  async function save() {
    const key = value.trim();
    setError("");
    // 密钥只会是英文数字，混进中文或空格时浏览器会直接报看不懂的错。
    if (!/^[\x21-\x7e]+$/.test(key)) return setError("密钥里不该有空格或中文，重新复制一次");
    setBusy(true);
    try {
      const { usable, balance } = await checkKey(key);
      await saveAiKey(key);
      toast(usable ? `密钥能用${balance ? `，账户还有 ${balance}` : ""}` : "密钥存好了，但账户没钱，充值后才能问", usable ? "ok" : "error");
      onDone(key);
    } catch (err: any) {
      setError(err instanceof AskError ? err.message : "没存上，再试一次");
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    await saveAiKey("");
    toast("密钥删掉了");
    onDone("");
  }
  return (
    <div>
      <h1 className="text-[17px] font-semibold text-slate-900">想问什么就问什么，要接上 DeepSeek</h1>
      <p className="mb-4 mt-1 text-[14px] leading-relaxed text-slate-600">{question ? "接好就回答你刚才问的。" : ""}现成的那几个问题不用接。</p>
      <Card className="p-4">
        <ol className="flex flex-col gap-2 text-[15px] text-slate-700">
          <li>1. 打开 <a className="text-blue-600 hover:underline" href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer">DeepSeek 开放平台</a>，注册登录，充一点钱。</li>
          <li>2. 在「API keys」页面新建一个密钥，复制下来。</li>
          <li>3. 粘贴到下面，点「保存」。</li>
        </ol>
        <form className="mt-5 flex flex-wrap items-center gap-3" onSubmit={(event) => { event.preventDefault(); if (value.trim() && !busy) save(); }}>
          <Field className="w-full max-w-md" type="password" autoComplete="off" autoFocus aria-label="DeepSeek 密钥" placeholder={current ? `现在用的是 ****${current.slice(-4)}，粘贴新的来换` : "粘贴密钥，sk- 开头"} value={value} onChange={(event) => setValue(event.target.value)} />
          <Button type="submit" variant="primary" disabled={!value.trim() || busy}>{busy ? "正在检查…" : "保存"}</Button>
          <Button onClick={onCancel}>返回</Button>
          {current && <Button variant="ghost" onClick={remove}>删掉密钥</Button>}
        </form>
        {error && <p className="mt-3 text-[14px] text-red-600" role="alert">{error}</p>}
        <ul className="mt-6 flex flex-col gap-1.5 border-t border-slate-100 pt-5 text-[14px] text-slate-500">
          <li>提问时，会把你的问题、前面聊过的内容和用得上的数据（商品名、流量、出单、进价、利润、退货原因）发给 DeepSeek。不提问就不发。</li>
          <li>费用由 DeepSeek 从你的账户里扣。</li>
          <li>密钥只存在这个浏览器里，不会进备份文件。</li>
        </ul>
      </Card>
    </div>
  );
}
