import { useEffect, useRef, useState } from "react";
import { CircleAlert, FolderOpen, HardDriveDownload, RotateCcw, Save } from "lucide-react";
import { backupNow, call, openBackupFolder, readBackup, type BackupState } from "./api";
import { cn, dateTime, useToast } from "./ui";

// 右上角的备份：平时每天自己存，点开能看存在哪、马上存一份、从备份恢复。
export function Backup() {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<BackupState>({});
  const boxRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const toast = useToast();

  const refresh = () => readBackup().then(setState, () => {});
  useEffect(() => { refresh(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (!boxRef.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open]);

  async function saveNow() {
    setBusy(true);
    try {
      await backupNow();
      toast("备份好了，在「下载」里的「看店助手备份」文件夹");
    } catch (err: any) {
      toast(err.message, "error");
    } finally {
      setBusy(false);
      refresh();
    }
  }

  async function restore(file: File) {
    if (!confirm("用这份备份替换现在的全部数据（成本、规则、记录），确定吗？")) return;
    try {
      const result = await call<any>("data.import", { file: JSON.parse(await file.text()) });
      toast(`已恢复，成本表里有 ${result.products} 个商品`);
      setTimeout(() => location.reload(), 800);
    } catch (err: any) {
      toast(err instanceof SyntaxError ? "这个文件不是备份文件" : err.message, "error");
    }
  }

  const item = "flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[14px] text-slate-700 transition hover:bg-slate-100 disabled:opacity-50";
  return (
    <div ref={boxRef} className="relative ml-auto shrink-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className={cn("flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-[13px] transition hover:bg-slate-100", state.error ? "text-amber-700" : "text-slate-500 hover:text-slate-800")}>
        {state.error ? <CircleAlert className="size-4" /> : <HardDriveDownload className="size-4" />}{state.error ? "备份没成功" : "自动备份"}
      </button>
      {open && (
        <div className="absolute right-0 top-11 w-72 rounded-2xl border border-slate-200 bg-white p-2 shadow-xl shadow-slate-900/10">
          <div className="px-3 pb-3 pt-2 text-[13px] leading-relaxed text-slate-500">
            <div className="text-[14px] font-medium text-slate-900">{state.at ? `${dateTime(state.at)} 备份过` : "还没备份过"}</div>
            {state.error && <div className="text-amber-700">上次没成功：{state.error}</div>}
            每天自动存一份到「下载」里的「看店助手备份」文件夹，留最近 7 份。
          </div>
          <div className="border-t border-slate-100 pt-2">
            <button type="button" className={item} disabled={busy} onClick={saveNow}><Save className="size-4 text-slate-400" />{busy ? "正在备份…" : "现在备份一份"}</button>
            {state.lastId != null && <button type="button" className={item} onClick={() => openBackupFolder(state.lastId!)}><FolderOpen className="size-4 text-slate-400" />打开备份文件夹</button>}
            <button type="button" className={item} onClick={() => fileRef.current?.click()}><RotateCcw className="size-4 text-slate-400" />从备份恢复</button>
          </div>
        </div>
      )}
      <input ref={fileRef} type="file" accept=".json" className="hidden" onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) restore(file);
        event.target.value = "";
      }} />
    </div>
  );
}
