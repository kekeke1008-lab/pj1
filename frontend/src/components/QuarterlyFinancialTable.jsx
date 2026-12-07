import { formatKRW, formatPercent } from "../utils/format.js";
import ScrollToLatest from "./ScrollToLatest.jsx";

const ROWS = [
  { key: "revenue", label: "매출액" },
  { key: "operatingProfit", label: "영업이익" },
  { key: "netIncome", label: "당기순이익" },
  { key: "totalAssets", label: "자산총계" },
  { key: "totalLiabilities", label: "부채총계" },
  { key: "totalEquity", label: "자본총계" },
  { key: "cashEquivalents", label: "현금성자산" },
  { key: "grossBorrowings", label: "총차입금" },
  { key: "netBorrowings", label: "순차입금" },
];

export default function QuarterlyFinancialTable({ periods }) {
  const valid = (periods ?? []).filter((p) => !p.error);
  if (valid.length === 0) {
    return <p className="text-sm text-slate-400 py-6 text-center">최근 분기 데이터가 없습니다</p>;
  }

  return (
    <div>
      <ScrollToLatest dependsOn={valid.length}>
        <table className="min-w-full whitespace-nowrap text-[13px] sm:text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th className="sticky left-0 bg-white py-2 pr-3 font-medium sm:pr-4">항목</th>
              {valid.map((p) => (
                <th key={`${p.year}-${p.period}`} className="py-2 pr-3 font-medium sm:pr-4">
                  {p.year} {p.period}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.key} className="border-b border-slate-100">
                <td className="sticky left-0 min-w-[6.5rem] max-w-[7rem] whitespace-normal bg-white py-2 pr-2 text-slate-600 sm:max-w-none sm:whitespace-nowrap sm:pr-4">{row.label}</td>
                {valid.map((p) => (
                  <td key={`${p.year}-${p.period}`} className="py-2 pr-3 sm:pr-4">
                    {formatKRW(p[row.key])}
                  </td>
                ))}
              </tr>
            ))}
            <tr className="border-b border-slate-100">
              <td className="sticky left-0 min-w-[6.5rem] max-w-[7rem] whitespace-normal bg-white py-2 pr-2 text-slate-600 sm:max-w-none sm:whitespace-nowrap sm:pr-4">부채비율</td>
              {valid.map((p) => (
                <td key={`${p.year}-${p.period}`} className="py-2 pr-3 sm:pr-4">
                  {formatPercent(
                    p.totalLiabilities !== undefined && p.totalEquity
                      ? (p.totalLiabilities / p.totalEquity) * 100
                      : null
                  )}
                </td>
              ))}
            </tr>
            <tr>
              <td className="sticky left-0 min-w-[6.5rem] max-w-[7rem] whitespace-normal bg-white py-2 pr-2 text-slate-600 sm:max-w-none sm:whitespace-nowrap sm:pr-4">차입금의존도</td>
              {valid.map((p) => (
                <td key={`${p.year}-${p.period}`} className="py-2 pr-3 sm:pr-4">
                  {formatPercent(
                    p.grossBorrowings !== undefined && p.totalAssets
                      ? (p.grossBorrowings / p.totalAssets) * 100
                      : null
                  )}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </ScrollToLatest>
      <p className="mt-2 text-xs text-slate-400">
        매출액·영업이익·당기순이익은 1분기를 제외하면 연초부터 해당 분기말까지의 누적 금액입니다
        (DART 분기·반기보고서 기준).
      </p>
    </div>
  );
}
