import { createContext, useContext, useState, type ReactNode } from "react";
import { Segmented, Select } from "./ui";

// 看哪个时段、哪家店：看板和核价、活动、加速、售后几页共用，换页不丢。
export type Period = "today" | "yesterday" | "7" | "30";
type Scope = { period: Period; setPeriod: (value: Period) => void; mallId: string; setMallId: (value: string) => void };
const ScopeContext = createContext<Scope | null>(null);

export function ScopeProvider({ children }: { children: ReactNode }) {
  const [period, setPeriod] = useState<Period>("7");
  const [mallId, setMallId] = useState("");
  return <ScopeContext.Provider value={{ period, setPeriod, mallId, setMallId }}>{children}</ScopeContext.Provider>;
}

export const useScope = () => useContext(ScopeContext)!;

export const PERIOD_NAME: Record<Period, string> = { today: "今天", yesterday: "昨天", "7": "近 7 天", "30": "近 30 天" };

export function ScopePicker({ stores }: { stores: Array<{ mallId: string; storeName: string }> }) {
  const { period, setPeriod, mallId, setMallId } = useScope();
  return (
    <>
      {(stores.length > 1 || mallId) && (
        <Select aria-label="店铺" value={mallId} onChange={(event) => setMallId(event.target.value)}>
          <option value="">全部店铺</option>
          {stores.map((store) => <option key={store.mallId} value={store.mallId}>{store.storeName}</option>)}
        </Select>
      )}
      <Segmented<Period> value={period} onChange={setPeriod} options={[["today", "今天"], ["yesterday", "昨天"], ["7", "7 天"], ["30", "30 天"]]} />
    </>
  );
}
