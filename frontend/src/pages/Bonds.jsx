import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api/client.js";
import { MAIN_RATINGS, isMainRating } from "../utils/ratings.js";

const OTHER = "기타·무등급"; // BBB+ 이하 및 등급 없는 채권

// 추정 민평 = AA- 3년 기준금리 + 등급별 가산폭(가정). 실제 개별민평은 채권평가사 데이터라 공개 API로는 받을 수 없다.
// 기준금리는 base가 null이면 한국은행 ECOS의 AA- 3년 민평(자동), 숫자면 사용자가 입력한 값.
const FALLBACK_BASE = 4.392; // ECOS AA- 3년 민평 2026-12-04 (ECOS 키가 없을 때)
const DEFAULT_ASSUMPTION = {
  base: null,
  spreads: { "AA+": -25, AA: -12.5, "AA-": 0, "A+": 40, A: 75, "A-": 140, "BBB+": 300 },
};
const STORAGE_KEY = "bonds.assumption.v2";
const ALL = "전체"; // 담당업체 전체

function loadAssumption() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (saved && (saved.base === null || typeof saved.base === "number") && saved.spreads) {
      return { base: saved.base, spreads: { ...DEFAULT_ASSUMPTION.spreads, ...saved.spreads } };
    }
  } catch {
    // 저장소를 쓸 수 없는 환경이면 기본값
  }
  return DEFAULT_ASSUMPTION;
}

function saveAssumption(a) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(a));
  } catch {
    // 무시
  }
}

const eok = (won) => (won === null || won === undefined ? null : won / 1e8);
const fmtEok = (won) => {
  const v = eok(won);
  return v === null ? "-" : Math.round(v).toLocaleString("ko-KR");
};
const fmtPct = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? "-" : `${v.toFixed(d)}%`);
const quarterOf = (date) => `Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
const isShinhan = (b) => /신한/.test(b.managers ?? "");

function estimatedYield(rating, assumption) {
  if (!rating || !(rating in assumption.spreads)) return null;
  return assumption.base + assumption.spreads[rating] / 100;
}

function weighted(list, valueOf) {
  let num = 0;
  let den = 0;
  for (const b of list) {
    const v = valueOf(b);
    if (v === null || v === undefined || !b.amount) continue;
    num += v * b.amount;
    den += b.amount;
  }
  return den ? num / den : null;
}

function downloadCsv(group, rows) {
  const head = ["만기일", "분기", "그룹", "발행사", "구분", "신용등급", "금액(억원)", "금리(%)", "추정민평(%)", "쿠폰-민평(bp)",
    "발행일", "주관사", "신한투자 주관", "외화환산", "기재 기준일", "신고회사"];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [head.map(esc).join(",")];
  for (const b of rows) {
    lines.push([
      b.maturityDate, quarterOf(b.maturityDate), b.group ?? "", b.issuer, b.offering, b.rating ?? "", eok(b.amount)?.toFixed(1),
      b.coupon ?? "", b.estYield?.toFixed(3) ?? "", b.gapBp ?? "", b.issueDate, b.managers, isShinhan(b) ? "O" : "",
      b.fxConverted ? "O" : "", b.asOf ?? "", b.filer,
    ].map(esc).join(","));
  }
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${group === ALL ? "담당업체전체" : group}_회사채만기.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

function SummaryCard({ label, value, sub }) {
  return (
    <div className="rounded-lg border bg-white p-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-lg font-bold">{value}</div>
      {sub && <div className="text-xs text-slate-500">{sub}</div>}
    </div>
  );
}

function AggTable({ title, rows }) {
  const total = rows.reduce((s, r) => s + r.total, 0);
  return (
    <div className="rounded-lg border bg-white p-3">
      <h3 className="mb-2 text-sm font-semibold">{title}</h3>
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-500">
          <tr>
            <th className="text-left font-medium">구분</th>
            <th className="text-right font-medium">공모</th>
            <th className="text-right font-medium">사모</th>
            <th className="text-right font-medium">합계</th>
            <th className="text-right font-medium">비중</th>
            <th className="text-right font-medium">건수</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t">
              <td className="py-1">{r.key}</td>
              <td className="text-right">{fmtEok(r.pub)}</td>
              <td className="text-right">{fmtEok(r.priv)}</td>
              <td className="text-right font-medium">{fmtEok(r.total)}</td>
              <td className="text-right text-slate-500">{total ? `${((r.total / total) * 100).toFixed(1)}%` : "-"}</td>
              <td className="text-right text-slate-500">{r.count}</td>
            </tr>
          ))}
          <tr className="border-t bg-slate-50 font-semibold">
            <td className="py-1">합계</td>
            <td className="text-right">{fmtEok(rows.reduce((s, r) => s + r.pub, 0))}</td>
            <td className="text-right">{fmtEok(rows.reduce((s, r) => s + r.priv, 0))}</td>
            <td className="text-right">{fmtEok(total)}</td>
            <td className="text-right">{total ? "100%" : "-"}</td>
            <td className="text-right">{rows.reduce((s, r) => s + r.count, 0)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function aggregate(list, keyOf) {
  const map = new Map();
  for (const b of list) {
    const k = keyOf(b);
    const r = map.get(k) ?? { key: k, pub: 0, priv: 0, total: 0, count: 0 };
    if (b.offering === "공모") r.pub += b.amount ?? 0;
    else r.priv += b.amount ?? 0;
    r.total += b.amount ?? 0;
    r.count += 1;
    map.set(k, r);
  }
  return [...map.values()];
}

const BUCKETS = [
  ["within1y", "1년 이하"], ["y1to2", "1~2년"], ["y2to3", "2~3년"], ["y3to4", "3~4년"],
  ["y4to5", "4~5년"], ["y5to10", "5~10년"], ["over10", "10년 초과"], ["total", "합계"],
];

export default function Bonds() {
  const [groups, setGroups] = useState([]);
  const [group, setGroup] = useState("");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [year, setYear] = useState("");
  const [offering, setOffering] = useState("전체");
  const [ratingsOn, setRatingsOn] = useState(() => new Set(MAIN_RATINGS));
  const [assumption, setAssumption] = useState(loadAssumption);
  const [showBalances, setShowBalances] = useState(false); // 휴대폰에서 잔액 대조표 펼침 여부
  const [showAssumption, setShowAssumption] = useState(false);
  const [market, setMarket] = useState(null);

  useEffect(() => {
    api.getMarketRates().then(setMarket).catch(() => setMarket(null));
  }, []);

  const autoRate = market?.rates?.aaMinus3y ?? null;
  const baseRate = assumption.base ?? autoRate?.value ?? FALLBACK_BASE;
  const effective = useMemo(() => ({ ...assumption, base: baseRate }), [assumption, baseRate]);

  useEffect(() => {
    api.listCompanies().then(({ companies }) => {
      const names = [...new Set(companies.map((c) => c.group))];
      setGroups(names);
      setGroup((g) => g || ALL);
    });
  }, []);

  const load = useCallback(async (refresh = false) => {
    if (!group) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.getGroupBonds(group, refresh);
      setData(res);
      const now = new Date();
      const defaultYear = String(now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear());
      const years = new Set(res.bonds.map((b) => b.maturityDate.slice(0, 4)));
      setYear((y) => (y && (y === "전체" || years.has(y)) ? y : years.has(defaultYear) ? defaultYear : "전체"));
    } catch (err) {
      setError(err.message);
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [group]);

  useEffect(() => {
    load();
  }, [load]);

  const updateAssumption = (next) => {
    setAssumption(next);
    saveAssumption(next);
  };

  const enriched = useMemo(() => {
    if (!data) return [];
    return data.bonds.map((b) => {
      const estYield = estimatedYield(b.rating, effective);
      const gapBp = estYield !== null && b.coupon !== null ? Math.round((b.coupon - estYield) * 100) : null;
      return { ...b, estYield, gapBp };
    });
  }, [data, effective]);

  const years = useMemo(() => [...new Set(enriched.map((b) => b.maturityDate.slice(0, 4)))].sort(), [enriched]);

  const rows = useMemo(
    () =>
      enriched.filter(
        (b) =>
          (year === "전체" || !year || b.maturityDate.startsWith(year)) &&
          (offering === "전체" || (offering === "공모" ? b.offering === "공모" : b.offering !== "공모")) &&
          ratingsOn.has(isMainRating(b.rating) ? b.rating : OTHER)
      ),
    [enriched, year, offering, ratingsOn]
  );

  // 등급 필터 때문에 빠진 채권(같은 연도·공모/사모 조건 안에서)
  const hidden = enriched.filter(
    (b) =>
      (year === "전체" || !year || b.maturityDate.startsWith(year)) &&
      (offering === "전체" || (offering === "공모" ? b.offering === "공모" : b.offering !== "공모")) &&
      !ratingsOn.has(isMainRating(b.rating) ? b.rating : OTHER)
  );
  const toggleRating = (r) =>
    setRatingsOn((prev) => {
      const next = new Set(prev);
      if (next.has(r)) next.delete(r);
      else next.add(r);
      return next;
    });

  const total = rows.reduce((s, b) => s + (b.amount ?? 0), 0);
  const shinhan = rows.filter(isShinhan);
  const byPeriod =
    year && year !== "전체"
      ? aggregate(rows, (b) => quarterOf(b.maturityDate)).sort((a, b) => a.key.localeCompare(b.key))
      : aggregate(rows, (b) => b.maturityDate.slice(0, 4)).sort((a, b) => a.key.localeCompare(b.key));
  const byIssuer = aggregate(rows, (b) => b.issuer).sort((a, b) => b.total - a.total);
  const isAll = group === ALL;
  const byGroup = aggregate(rows, (b) => b.group ?? "-").sort((a, b) => b.total - a.total);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">회사채 만기</h2>
          <p className="text-sm text-slate-500">
            DART 정기보고서 '채무증권 발행실적' 기준 미상환 회사채 (CP·전단채·신종자본증권 제외) · 설정에 등록한 담당업체 기준
          </p>
        </div>
        <div className="grid w-full grid-cols-3 gap-2 text-sm md:flex md:w-auto md:flex-wrap md:items-center">
          <select className="col-span-3 rounded border bg-white px-2 py-2 md:py-1" value={group} onChange={(e) => { setGroup(e.target.value); setYear(""); }}>
            <option value={ALL}>담당업체 전체</option>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
          <select className="col-span-2 rounded border bg-white px-2 py-2 md:py-1" value={year} onChange={(e) => setYear(e.target.value)}>
            <option value="전체">전체 만기</option>
            {years.map((y) => (
              <option key={y} value={y}>{y}년 만기</option>
            ))}
          </select>
          <select className="rounded border bg-white px-2 py-2 md:py-1" value={offering} onChange={(e) => setOffering(e.target.value)}>
            <option>전체</option>
            <option>공모</option>
            <option>사모</option>
          </select>
          <button className="rounded border bg-white px-2 py-2 hover:bg-slate-100 md:px-3 md:py-1" onClick={() => setShowAssumption((v) => !v)}>
            민평 가정
          </button>
          <button
            className="rounded border bg-white px-2 py-2 hover:bg-slate-100 disabled:opacity-50 md:px-3 md:py-1"
            disabled={!rows.length}
            onClick={() => downloadCsv(group, rows)}
          >
            <span className="md:hidden">CSV 받기</span>
            <span className="hidden md:inline">엑셀(CSV) 받기</span>
          </button>
          <button
            className="rounded bg-slate-900 px-2 py-2 text-white disabled:opacity-50 md:px-3 md:py-1"
            disabled={loading}
            onClick={() => load(true)}
          >
            {loading ? "불러오는 중…" : "DART 새로고침"}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="mr-1 text-slate-500">신용등급</span>
        {[...MAIN_RATINGS, OTHER].map((r) => (
          <button
            key={r}
            onClick={() => toggleRating(r)}
            className={`rounded-full border px-2 py-1 ${ratingsOn.has(r) ? "border-slate-900 bg-slate-900 text-white" : "bg-white text-slate-400"}`}
          >
            {r}
          </button>
        ))}
        {hidden.length > 0 && (
          <span className="ml-1 text-slate-500">
            등급 필터로 제외: {hidden.length}건 {fmtEok(hidden.reduce((s, b) => s + (b.amount ?? 0), 0))}억원
          </span>
        )}
      </div>

      {showAssumption && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm">
          <div className="mb-2 font-semibold">추정 민평 가정 (3년물 기준)</div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-1">
              AA- 3년 기준금리
              <input
                type="number"
                step="0.01"
                className="w-20 rounded border px-1 text-right"
                value={baseRate}
                onChange={(e) => updateAssumption({ ...assumption, base: e.target.value === "" ? null : Number(e.target.value) })}
              />
              %
              <span className="ml-1 text-xs text-slate-500">
                {assumption.base !== null
                  ? "(직접 입력)"
                  : autoRate
                    ? `(자동: ECOS ${autoRate.date} AA- 민평)`
                    : "(ECOS 미연결 — 2026-12-04 값)"}
              </span>
            </label>
            {Object.entries(assumption.spreads).map(([g, bp]) => (
              <label key={g} className="flex items-center gap-1">
                {g}
                <input
                  type="number"
                  step="5"
                  className="w-16 rounded border px-1 text-right"
                  value={bp}
                  onChange={(e) =>
                    updateAssumption({ ...assumption, spreads: { ...assumption.spreads, [g]: Number(e.target.value) } })
                  }
                />
                bp
              </label>
            ))}
            <button className="rounded border px-2 py-0.5" onClick={() => updateAssumption(DEFAULT_ASSUMPTION)}>
              기본값
            </button>
          </div>
          <p className="mt-2 text-xs text-slate-600">
            기본값: 한국은행 ECOS AA- 3년 민평(자동 갱신, '기본값' 버튼으로 복귀) + 등급별 가산폭은 과거 일반 수준을 가정한 값입니다.
            잔존만기가 짧은 채권의 실제 민평은 3년물보다 낮을 수 있습니다. 실제 개별민평을 받으면 여기 숫자를 바꾸세요(이 브라우저에 저장).
          </p>
        </div>
      )}

      {error && <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loading && !data && (
        <div className="rounded border bg-white p-6 text-center text-sm text-slate-500">
          DART에서 계열사 회사채 발행 내역을 모으는 중입니다(처음 한 번은 그룹당 10초 안팎, 전체는 1~2분 걸릴 수 있습니다)…
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <SummaryCard
              label={`${year && year !== "전체" ? `${year}년 만기` : "전체 미상환"} 합계`}
              value={`${fmtEok(total)}억원`}
              sub={`${rows.length}건 · 공모 ${fmtEok(rows.filter((b) => b.offering === "공모").reduce((s, b) => s + b.amount, 0))}억`}
            />
            <SummaryCard
              label="가중평균 금리(쿠폰)"
              value={fmtPct(weighted(rows, (b) => b.coupon))}
              sub={`추정 민평 ${fmtPct(weighted(rows, (b) => b.estYield))}`}
            />
            <SummaryCard
              label="신한투자증권 주관 참여"
              value={`${fmtEok(shinhan.reduce((s, b) => s + b.amount, 0))}억원`}
              sub={`${shinhan.length}건 · ${total ? ((shinhan.reduce((s, b) => s + b.amount, 0) / total) * 100).toFixed(1) : 0}%`}
            />
            <SummaryCard
              label="데이터 기준"
              value={(data.bonds.map((b) => b.asOf).filter(Boolean).sort().pop() ?? "-").slice(0, 10)}
              sub={`조회 ${new Date(data.fetchedAt).toLocaleString("ko-KR")}`}
            />
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            <AggTable title={year && year !== "전체" ? "분기별 만기" : "연도별 만기"} rows={byPeriod} />
            <AggTable title={isAll ? "그룹별 만기" : "발행사별 만기"} rows={isAll ? byGroup : byIssuer} />
          </div>
          {isAll && <AggTable title="발행사별 만기" rows={byIssuer} />}

          {/* 휴대폰: 채권 한 건을 카드로 */}
          <ul className="space-y-2 md:hidden">
            {rows.map((b, i) => (
              <li key={`${b.issuer}-${b.issueDate}-${b.maturityDate}-${i}`} className="rounded-lg border bg-white p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {b.issuer}
                      <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-xs font-normal">{b.rating ?? "무등급"}</span>
                    </div>
                    <div className="text-xs text-slate-500">
                      {isAll ? `${b.group} · ` : ""}{b.offering}{b.fxConverted ? " · 외화" : ""} · 발행 {b.issueDate}
                    </div>
                  </div>
                  <div className="flex-none text-right">
                    <div className="font-bold">{fmtEok(b.amount)}억</div>
                    <div className="text-xs text-slate-500">{b.maturityDate}</div>
                  </div>
                </div>
                <div className="mt-2 grid grid-cols-3 gap-2 rounded bg-slate-50 p-2 text-center text-xs">
                  <div><div className="text-slate-400">쿠폰</div><div className="font-medium">{fmtPct(b.coupon)}</div></div>
                  <div><div className="text-slate-400">추정 민평</div><div className="font-medium">{b.estYield === null ? "-" : fmtPct(b.estYield)}</div></div>
                  <div>
                    <div className="text-slate-400">차이(bp)</div>
                    <div className={`font-medium ${b.gapBp > 0 ? "text-red-600" : ""}`}>{b.gapBp === null ? "-" : b.gapBp}</div>
                  </div>
                </div>
                {b.managers && b.managers !== "-" && (
                  <div className="mt-1.5 text-xs text-slate-500">
                    {isShinhan(b) && <span className="mr-1 rounded bg-blue-600 px-1 text-[10px] text-white">신한</span>}
                    주관 {b.managers}
                  </div>
                )}
              </li>
            ))}
            {!rows.length && <li className="rounded-lg border bg-white p-6 text-center text-sm text-slate-500">조건에 맞는 회사채가 없습니다.</li>}
          </ul>

          <div className="hidden overflow-x-auto rounded-lg border bg-white md:block">
            <table className="w-full min-w-[1100px] text-sm">
              <thead className="bg-slate-800 text-xs text-white">
                <tr>
                  {["만기일", "분기", ...(isAll ? ["그룹"] : []), "발행사", "구분", "등급", "금액(억원)", "금리", "추정 민평", "쿠폰−민평", "발행일", "주관사", "신한"].map((h) => (
                    <th key={h} className="px-2 py-2 text-left font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((b, i) => (
                  <tr key={`${b.issuer}-${b.issueDate}-${b.maturityDate}-${i}`} className="border-t hover:bg-slate-50">
                    <td className="px-2 py-1 whitespace-nowrap">{b.maturityDate}</td>
                    <td className="px-2 py-1">{quarterOf(b.maturityDate)}</td>
                    {isAll && <td className="px-2 py-1 whitespace-nowrap text-slate-500">{b.group}</td>}
                    <td className="px-2 py-1 whitespace-nowrap">{b.issuer}</td>
                    <td className="px-2 py-1 whitespace-nowrap">
                      {b.offering}
                      {b.fxConverted && (
                        <span className="ml-1 rounded bg-amber-100 px-1 text-xs text-amber-800" title="외화채: 결산일 환율로 환산한 원화 금액">
                          외화
                        </span>
                      )}
                    </td>
                    <td className="px-2 py-1">{b.rating ?? "-"}</td>
                    <td className="px-2 py-1 text-right">{fmtEok(b.amount)}</td>
                    <td className="px-2 py-1 text-right">{fmtPct(b.coupon)}</td>
                    <td className="px-2 py-1 text-right text-slate-600">{b.estYield === null ? "판단불가" : fmtPct(b.estYield)}</td>
                    <td className={`px-2 py-1 text-right ${b.gapBp > 0 ? "text-red-600" : "text-slate-600"}`}>
                      {b.gapBp === null ? "-" : b.gapBp.toLocaleString("ko-KR")}
                    </td>
                    <td className="px-2 py-1 whitespace-nowrap">{b.issueDate}</td>
                    <td className="px-2 py-1 text-xs text-slate-600" title={`기재 기준 ${b.asOf ?? "-"} · 신고 ${b.filer}`}>
                      {b.managers || "-"}
                    </td>
                    <td className="px-2 py-1 text-center">{isShinhan(b) ? "●" : ""}</td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr>
                    <td colSpan={isAll ? 13 : 12} className="p-6 text-center text-slate-500">조건에 맞는 회사채가 없습니다.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <button
            className="w-full rounded-lg border bg-white py-2 text-sm text-slate-600 md:hidden"
            onClick={() => setShowBalances((v) => !v)}
          >
            DART 미상환 잔액 대조표 {showBalances ? "접기 ▲" : "보기 ▼"}
          </button>
          <div className={`overflow-x-auto rounded-lg border bg-white p-3 md:block ${showBalances ? "block" : "hidden"}`}>
            <h3 className="mb-1 text-sm font-semibold">DART 공시 '회사채 미상환 잔액' (잔존만기별, 억원)</h3>
            <p className="mb-2 text-xs text-slate-500">
              각사 최신 정기보고서 기준. 위 목록의 누락 여부를 대조하는 용도입니다(지주사는 종속회사 포함 연결 기준). 이 표는 등급 필터와 무관한 전체 잔액입니다.
            </p>
            <table className="w-full min-w-[800px] text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  {isAll && <th className="text-left font-medium">그룹</th>}
                  <th className="text-left font-medium">회사</th>
                  <th className="text-left font-medium">기준일</th>
                  {BUCKETS.map(([, label]) => (
                    <th key={label} className="text-right font-medium">{label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.balances.map((c) => (
                  <tr key={c.corpCode} className="border-t">
                    {isAll && <td className="py-1 text-slate-500">{c.group}</td>}
                    <td className="py-1">{c.corpName}</td>
                    <td>{c.balance?.asOf ?? "공시 없음"}</td>
                    {BUCKETS.map(([k]) => (
                      <td key={k} className={`text-right ${k === "total" ? "font-medium" : ""}`}>
                        {c.balance?.total ? fmtEok(c.balance.total[k]) : "-"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
            <li>
              지주사 정기보고서에 기재된 종속회사(예: CJ CGV, CJ라이브시티) 발행분도 포함됩니다. 같은 채권이 여러 보고서에
              반복 기재되면 가장 최근 결산일 기재를 씁니다(주관사 칸에 마우스를 올리면 기재 기준일 표시).
            </li>
            <li>외화채는 보고서 결산일 환율로 환산한 원화 금액이라 실제 상환액은 환율에 따라 달라집니다.</li>
            <li>신용등급은 발행사의 가장 최근 발행분 공시 등급입니다. 무등급 사모채(종속회사 등)는 추정 민평을 계산하지 않습니다.</li>
            <li>DART 정기보고서에 기재되지 않은 소규모 사모채, CP·전단채, 신종자본증권은 포함되지 않습니다.</li>
          </ul>
        </>
      )}
    </div>
  );
}
