import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";

export const cn = (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" ");

export const yuan = (value: unknown) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return `¥${number.toFixed(2).replace(/\.00$/, "")}`;
};

export const dateTime = (iso: string) => {
  const time = Date.parse(iso || "");
  if (!Number.isFinite(time)) return "—";
  return new Date(time).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function Button({ children, variant = "default", className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "default" | "primary" | "ghost" }) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-4 text-[14px] font-medium transition active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50",
        variant === "primary" && "bg-blue-600 text-white shadow-sm shadow-blue-600/25 hover:bg-blue-700",
        variant === "default" && "border border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50",
        variant === "ghost" && "text-slate-500 hover:bg-slate-100 hover:text-slate-800",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

const fieldBox = "flex h-10 items-center rounded-xl border bg-white transition focus-within:border-blue-500 focus-within:ring-4 focus-within:ring-blue-500/10";

// 带前后缀的输入框，比如「¥ [  ] 」「[  ] 克」。
export function Field({ prefix, suffix, warn, className, inputClassName, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, "prefix"> & {
  prefix?: ReactNode; suffix?: ReactNode; warn?: boolean; inputClassName?: string;
}) {
  return (
    <label className={cn(fieldBox, warn ? "border-amber-300 bg-amber-50/40" : "border-slate-200 hover:border-slate-300", className)}>
      {prefix && <span className="pl-3 text-[14px] text-slate-400">{prefix}</span>}
      <input
        className={cn("h-full w-full min-w-0 bg-transparent px-3 text-[15px] text-slate-900 outline-none placeholder:text-slate-300", prefix != null && "pl-1.5", suffix != null && "pr-1.5", inputClassName)}
        {...props}
      />
      {suffix && <span className="shrink-0 pr-3 text-[13px] text-slate-400">{suffix}</span>}
    </label>
  );
}

export function Select({ className, children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(fieldBox, "min-w-0 max-w-full border-slate-200 px-3 text-[14px] text-slate-700 outline-none hover:border-slate-300", className)} {...props}>
      {children}
    </select>
  );
}

export function Segmented<T extends string>({ value, options, onChange, size = "md" }: {
  value: T; options: Array<[T, ReactNode]>; onChange: (value: T) => void; size?: "md" | "lg";
}) {
  return (
    <div className="inline-flex rounded-xl bg-slate-100 p-1">
      {options.map(([key, label]) => (
        <button
          key={key}
          type="button"
          onClick={() => onChange(key)}
          className={cn(
            "rounded-lg px-3.5 text-[14px] transition",
            size === "lg" ? "h-9" : "h-8",
            value === key ? "bg-white font-medium text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function PageTitle({ title, hint, right }: { title: string; hint?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-[24px] font-semibold tracking-tight text-slate-900">{title}</h1>
        {hint && <p className="mt-1.5 text-[14px] leading-relaxed text-slate-500">{hint}</p>}
      </div>
      {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn("rounded-2xl border border-slate-200/70 bg-white shadow-[0_1px_2px_rgba(15,23,42,.04)]", className)}>{children}</section>;
}

export function Loading({ text = "正在读取…" }: { text?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-20 text-[14px] text-slate-400">
      <Loader2 className="size-4 animate-spin" /> {text}
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      {icon && <div className="mb-4 grid size-14 place-items-center rounded-2xl bg-blue-50 text-blue-600">{icon}</div>}
      <div className="text-[16px] font-medium text-slate-800">{title}</div>
      {children && <div className="mt-2 max-w-md text-[14px] leading-relaxed text-slate-500">{children}</div>}
    </div>
  );
}

export type Tone = "slate" | "green" | "amber" | "red" | "blue";
export function Badge({ children, tone = "slate" }: { children: ReactNode; tone?: Tone }) {
  const tones: Record<Tone, string> = {
    slate: "bg-slate-100 text-slate-600",
    green: "bg-emerald-50 text-emerald-700",
    amber: "bg-amber-50 text-amber-700",
    red: "bg-red-50 text-red-600",
    blue: "bg-blue-50 text-blue-700",
  };
  return <span className={cn("inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-[12px] font-medium", tones[tone])}>{children}</span>;
}

export function Thumb({ src, size = "md" }: { src?: string; size?: "md" | "lg" }) {
  const box = size === "lg" ? "size-14 rounded-xl" : "size-11 rounded-lg";
  // 图打不开时换成灰块，不露出破图标。
  const [broken, setBroken] = useState("");
  return src && src !== broken
    ? <img src={src} alt="" onError={() => setBroken(src)} loading="lazy" referrerPolicy="no-referrer" className={cn(box, "shrink-0 bg-slate-100 object-cover ring-1 ring-slate-900/5")} />
    : <div className={cn(box, "shrink-0 bg-slate-100")} />;
}

// 屏幕下方浮出来的保存条：有改动才出现。
export function SaveBar({ show, text, saving, onSave, onCancel }: { show: boolean; text: ReactNode; saving: boolean; onSave: () => void; onCancel?: () => void }) {
  return (
    <div className={cn("pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center transition-all duration-200", show ? "translate-y-0 opacity-100" : "translate-y-4 opacity-0")}>
      <div className={cn("flex items-center gap-4 rounded-2xl bg-slate-900 py-2.5 pl-5 pr-2.5 text-[14px] text-white shadow-2xl shadow-slate-900/30", show && "pointer-events-auto")}>
        <span>{text}</span>
        {onCancel && <button type="button" onClick={onCancel} className="h-9 rounded-xl px-3 text-slate-300 hover:bg-white/10 hover:text-white">撤销</button>}
        <button type="button" disabled={saving} onClick={onSave} className="h-9 rounded-xl bg-blue-500 px-5 font-medium hover:bg-blue-400 disabled:opacity-60">
          {saving ? "保存中…" : "保存"}
        </button>
      </div>
    </div>
  );
}

// 屏幕上方的小提示。
type Toast = { id: number; text: string; tone: "ok" | "error" };
const ToastContext = createContext<(text: string, tone?: "ok" | "error") => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: "ok" | "error" = "ok") => {
    const id = Date.now() + Math.random();
    setToasts((list) => [...list, { id, text, tone }]);
    setTimeout(() => setToasts((list) => list.filter((item) => item.id !== id)), tone === "error" ? 6000 : 2600);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-20 z-50 flex flex-col items-center gap-2">
        {toasts.map((toast) => (
          <div key={toast.id} className="flex items-center gap-2 rounded-xl bg-white px-4 py-3 text-[14px] text-slate-800 shadow-xl shadow-slate-900/10 ring-1 ring-slate-900/5">
            {toast.tone === "error" ? <XCircle className="size-5 text-red-500" /> : <CheckCircle2 className="size-5 text-emerald-500" />}
            {toast.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

// 读数据的小钩子：path + body 变了就重新读。
export function useData<T>(path: string, body: unknown, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let alive = true;
    setError("");
    import("./api").then(({ call }) => call<T>(path, body))
      .then((result) => { if (alive) setData(result); })
      .catch((err) => { if (alive) setError(String(err?.message || err)); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, JSON.stringify(body), version, ...deps]);
  return { data, error, reload: () => setVersion((value) => value + 1) };
}

// 作者署名：侧栏和大页面最底下一行小字，点一下复制微信号。换微信只改这里和安装说明。
const AUTHOR_WECHAT = "cincwai";
export function Author({ className }: { className?: string }) {
  const toast = useToast();
  const copy = () => navigator.clipboard.writeText(AUTHOR_WECHAT).then(() => toast("微信号复制好了"), () => toast("没复制成", "error"));
  return (
    <div className={cn("text-center text-[12px] text-slate-500", className)}>
      <button type="button" title="点一下复制微信号" onClick={copy} className="rounded px-2 py-1 hover:text-blue-700">作者微信：{AUTHOR_WECHAT}</button>
    </div>
  );
}
