import { Link } from "react-router-dom";
import { formatKRW, yoyChange } from "../utils/format.js";

function ChangeBadge({ value }) {
  if (value === null || value === undefined) return null;
  const positive = value >= 0;
  return (
    <span
      className={`whitespace-nowrap rounded px-1 py-0.5 text-[11px] font-medium sm:px-1.5 sm:text-xs ${
        positive ? "bg-red-50 text-red-600" : "bg-blue-50 text-blue-600"
      }`}
    >
      {positive ? "▲" : "▼"} {Math.abs(value).toFixed(1)}%
    </span>
  );
}

const METRICS = [
  ["revenue", "매출액"],
  ["operatingProfit", "영업이익"],
  ["netIncome", "당기순이익"],
];

export default function CompanyCard({ company, financials, newsCount, loading }) {
  const validYears = (financials ?? []).filter((y) => !y.error);
  const latest = validYears[validYears.length - 1];
  const prev = validYears[validYears.length - 2];

  return (
    <Link
      to={`/company/${company.corpCode}`}
      className="block rounded-lg border border-slate-200 bg-white p-3 transition-shadow hover:shadow-md sm:p-4"
    >
      <div className="flex items-start justify-between">
        <div className="flex items-baseline gap-2 sm:block">
          <p className="order-2 text-xs text-slate-400">{company.group}</p>
          <h3 className="font-semibold text-slate-800">{company.corpName}</h3>
        </div>
        {newsCount !== undefined && (
          <span className="flex-none rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">
            뉴스 {newsCount}
          </span>
        )}
      </div>

      {loading ? (
        <p className="mt-2 text-sm text-slate-400 sm:mt-4">재무 데이터 불러오는 중...</p>
      ) : latest ? (
        <>
          {/* 휴대폰: 지표 3개를 한 줄에 / 넓은 화면: 지표마다 한 줄 */}
          <div className="mt-2 grid grid-cols-3 gap-2 text-sm sm:mt-3 sm:block sm:space-y-1.5">
            {METRICS.map(([key, label]) => (
              <div key={key} className="min-w-0 sm:flex sm:items-center sm:justify-between">
                <span className="block text-xs text-slate-500 sm:text-sm">{label}</span>
                <span className="block sm:flex sm:items-center sm:gap-1.5">
                  <span className="block text-[13px] font-medium leading-tight sm:inline sm:text-sm sm:font-normal">
                    {formatKRW(latest[key])}
                  </span>
                  <ChangeBadge value={yoyChange(latest[key], prev?.[key])} />
                </span>
              </div>
            ))}
          </div>
          <p className="pt-1 text-[11px] text-slate-400 sm:text-xs">{latest.year}년 기준</p>
        </>
      ) : (
        <p className="mt-2 text-sm text-slate-400 sm:mt-4">재무 데이터 없음</p>
      )}
    </Link>
  );
}
