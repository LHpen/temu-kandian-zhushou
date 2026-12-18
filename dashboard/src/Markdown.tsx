import { Fragment, type ReactNode } from "react";

// 把回答里的加粗、列表、小表格画出来。只认这几样，别的原样当文字显示：不画链接和图片，免得回答里混进外面的地址。
function inline(text: string): ReactNode {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, index) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4 ? <strong key={index} className="font-semibold text-slate-900">{part.slice(2, -2)}</strong>
      : part.startsWith("`") && part.endsWith("`") && part.length > 2 ? <span key={index} className="rounded bg-slate-100 px-1">{part.slice(1, -1)}</span>
        : <Fragment key={index}>{part}</Fragment>);
}

const isTable = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const cells = (line: string) => line.trim().slice(1, -1).split("|").map((cell) => cell.trim());
const isNumber = (text: string) => /^[+\-¥$]*[\d,.]+\s*[%万单件个元次]?$/.test(text);

export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim() || /^\s*(-{3,}|\*{3,})\s*$/.test(line)) { i += 1; continue; }
    const key = i;
    if (isTable(line)) {
      const rows: string[][] = [];
      while (i < lines.length && isTable(lines[i])) { if (!/^[\s|:-]+$/.test(lines[i])) rows.push(cells(lines[i])); i += 1; }
      const [head, ...body] = rows;
      if (!head) continue;
      blocks.push(
        <div key={key} className="overflow-x-auto">
          <table className="w-full text-[14px]">
            <thead><tr className="border-b border-slate-200 text-left text-slate-500">{head.map((cell, n) => <th key={n} className="whitespace-nowrap py-2 pr-4 font-normal">{inline(cell)}</th>)}</tr></thead>
            <tbody>{body.map((row, r) => <tr key={r} className="border-b border-slate-100 last:border-0">{row.map((cell, n) => <td key={n} className={`py-2 pr-4 align-top ${isNumber(cell) ? "whitespace-nowrap tabular-nums" : ""}`}>{inline(cell)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const item = /^(\s*)([-*•]|\d+[.、)])\s+(.*)$/;
    if (item.test(line)) {
      const items: Array<{ mark: string; text: string; deep: boolean }> = [];
      for (let hit = item.exec(lines[i]); hit; hit = i < lines.length ? item.exec(lines[i]) : null) {
        items.push({ mark: /\d/.test(hit[2]) ? hit[2].replace(/\D/g, "") + "." : "•", text: hit[3], deep: hit[1].length >= 2 });
        i += 1;
      }
      blocks.push(
        <ul key={key} className="flex flex-col gap-1.5">
          {items.map((entry, n) => <li key={n} className={`flex gap-2 ${entry.deep ? "ml-6" : ""}`}><span className="shrink-0 tabular-nums text-slate-400">{entry.mark}</span><span className="min-w-0">{inline(entry.text)}</span></li>)}
        </ul>,
      );
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) { blocks.push(<h3 key={key} className="pt-1 font-semibold text-slate-900">{inline(heading[1])}</h3>); i += 1; continue; }
    blocks.push(<p key={key}>{inline(line.replace(/^>\s?/, ""))}</p>);
    i += 1;
  }
  return <div className="flex flex-col gap-3 text-[15px] leading-relaxed text-slate-700">{blocks}</div>;
}
