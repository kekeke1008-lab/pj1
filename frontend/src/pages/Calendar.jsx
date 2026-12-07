import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client.js";
import { MAIN_RATINGS, isMainRating } from "../utils/ratings.js";
import { FALLBACK_BASE, estimatedYield, loadAssumption } from "../utils/yields.js";

const ALL = "전체";
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

// 이벤트 종류(필터 단위)와 색
const KINDS = [
  { key: "bond", label: "회사채 만기", chip: "bg-blue-100 text-blue-800 border-blue-200", dot: "bg-blue-500", on: true },
  { key: "shortTerm", label: "CP·전단채 만기", chip: "bg-sky-50 text-sky-800 border-sky-200", dot: "bg-sky-400", on: true },
  { key: "mezzanine", label: "메자닌 일정", chip: "bg-violet-100 text-violet-800 border-violet-200", dot: "bg-violet-500", on: true },
  { key: "rating", label: "신용등급 뉴스", chip: "bg-amber-100 text-amber-800 border-amber-300", dot: "bg-amber-500", on: true },
  { key: "opportunity", label: "공시: 영업기회", chip: "bg-emerald-100 text-emerald-800 border-emerald-200", dot: "bg-emerald-500", on: true },
  { key: "risk", label: "공시: 리스크", chip: "bg-rose-100 text-rose-800 border-rose-200", dot: "bg-rose-500", on: true },
  { key: "info", label: "공시: 참고(실적·배당·정기보고서)", chip: "bg-slate-100 text-slate-700 border-slate-200", dot: "bg-slate-400", on: false },
];
const kindOf = (e) => (e.type === "disclosure" ? e.tone : e.type);
const kindMeta = Object.fromEntries(KINDS.map((k) => [k.key, k]));

const pad = (n) => String(n).padStart(2, "0");
const toKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayKey = () => toKey(new Date());
const fmtEok = (won) => (won ? `${Math.round(won / 1e8).toLocaleString("ko-KR")}억` : "");
const daysUntil = (dateKey) => Math.round((new Date(dateKey) - new Date(todayKey())) / 86400000);

function monthMatrix(year, month) {
  const first = new Date(year, month, 1);
  const start = new Date(year, month, 1 - first.getDay());
  return Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
}

function EventRow({ e }) {
  const meta = kindMeta[kindOf(e)];
  const d = daysUntil(e.date);
  return (
    <li className="flex gap-2 border-t py-2 first:border-t-0">
      <span className={`mt-1.5 h-2 w-2 flex-none rounded-full ${meta?.dot ?? "bg-slate-300"}`} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-sm">
          <span className="font-medium">{e.title}</span>
          {e.amount ? <span className="text-slate-700">{fmtEok(e.amount)}</span> : null}
          {e.shinhan && <span className="rounded bg-blue-600 px-1 text-[10px] text-white">신한 주관</span>}
          {e.correction && <span className="rounded bg-slate-200 px-1 text-[10px]">정정</span>}
        </div>
        <div className="text-xs text-slate-500">
          {e.date} {e.type !== "disclosure" && d >= 0 ? `(D-${d})` : ""} · {e.group} · {e.company} · {e.category}
        </div>
        {e.detail && <div className="truncate text-xs text-slate-500" title={e.detail}>{e.detail}</div>}
      </div>
      {e.url && (
        <a href={e.url} target="_blank" rel="noreferrer" className="flex-none self-center text-xs text-blue-600 hover:underline">
          {e.type === "rating" ? "기사" : "공시"}
        </a>
      )}
    </li>
  );
}

export default function Calendar() {
  const [groups, setGroups] = useState([]);
  const [group, setGroup] = useState(ALL);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [enabled, setEnabled] = useState(() => Object.fromEntries(KINDS.map((k) => [k.key, k.on])));
  const [cursor, setCursor] = useState(() => {
    const n = new Date();
    return { year: n.getFullYear(), month: n.getMonth() };
  });
  const [selected, setSelected] = useState(null);
  const [allRatings, setAllRatings] = useState(false); // false면 회사채 만기는 A- 이상만
  const [market, setMarket] = useState(null);
  const [assumption] = useState(loadAssumption); // 회사채 만기 페이지의 '민평 가정'
  const aaMinus = market?.rates?.aaMinus3y ?? null;
  const yieldBase = { ...assumption, base: assumption.base ?? aaMinus?.value ?? FALLBACK_BASE };
  const listRef = useRef(null); // 휴대폰에서 날짜를 누르면 상세 목록으로 이동

  useEffect(() => {
    if (selected && window.matchMedia("(max-width: 767px)").matches) {
      listRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [selected]);

  useEffect(() => {
    api.getMarketRates().then(setMarket).catch(() => setMarket(null));
  }, []);

  useEffect(() => {
    api.listCompanies().then(({ companies }) => setGroups([...new Set(companies.map((c) => c.group))]));
  }, []);

  const load = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      setData(await api.getCalendar(group, refresh));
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

  // 회사채 만기는 기본적으로 AAA~A- 등급만
  const events = useMemo(
    () => (data?.events ?? []).filter((e) => allRatings || e.type !== "bond" || isMainRating(e.rating)),
    [data, allRatings]
  );
  const visible = useMemo(() => events.filter((e) => enabled[kindOf(e)]), [events, enabled]);
  const byDate = useMemo(() => {
    const m = new Map();
    for (const e of visible) (m.get(e.date) ?? m.set(e.date, []).get(e.date)).push(e);
    return m;
  }, [visible]);

  const cells = monthMatrix(cursor.year, cursor.month);
  const monthPrefix = `${cursor.year}-${pad(cursor.month + 1)}`;
  const monthEvents = visible.filter((e) => e.date.startsWith(monthPrefix));
  const monthMaturity = monthEvents
    .filter((e) => e.type === "bond" || e.type === "shortTerm" || e.type === "mezzanine")
    .reduce((s, e) => s + (e.amount ?? 0), 0);
  const listEvents = selected ? byDate.get(selected) ?? [] : monthEvents;

  const today = todayKey();
  const upcoming = events
    .filter((e) => ["bond", "shortTerm", "mezzanine"].includes(e.type) && enabled[kindOf(e)] && e.date >= today && daysUntil(e.date) <= 180)
    .slice(0, 30);
  const recent = (data?.events ?? [])
    .filter((e) => e.type === "disclosure" && e.tone !== "info" && enabled[e.tone] && daysUntil(e.date) >= -30 && e.date <= today)
    .reverse()
    .slice(0, 20);

  const ratingNews = (data?.events ?? []).filter((e) => e.type === "rating").reverse();

  const move = (delta) => {
    setSelected(null);
    setCursor(({ year, month }) => {
      const d = new Date(year, month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };
  const goToday = () => {
    const n = new Date();
    setCursor({ year: n.getFullYear(), month: n.getMonth() });
    setSelected(todayKey());
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold">영업기회 캘린더</h2>
          <p className="text-sm text-slate-500">
            회사채·CP·메자닌 만기 일정과 최근 {data?.lookbackFrom ? `${data.lookbackFrom} 이후 ` : ""}공시를 영업기회·리스크로 분류해 표시
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select className="rounded border px-2 py-1" value={group} onChange={(e) => setGroup(e.target.value)}>
            <option value={ALL}>담당업체 전체</option>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
          <button className="rounded bg-slate-900 px-3 py-1 text-white disabled:opacity-50" disabled={loading} onClick={() => load(true)}>
            {loading ? "불러오는 중…" : "DART 새로고침"}
          </button>
        </div>
      </div>

      <div className="rounded-lg border bg-white px-3 py-2">
        <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3">
          <h3 className="text-sm font-semibold">회사채 우량등급 금리 (3년)</h3>
          <span className="text-[11px] text-slate-400">
            {aaMinus ? `${aaMinus.date} 기준 · AA-는 한국은행 ECOS 민평, 나머지는 추정` : "ECOS 미연결 — 2026-12-04 AA- 민평 기준 추정"}
          </span>
        </div>
        <div className="grid grid-cols-4 gap-1 text-center md:grid-cols-7">
          {MAIN_RATINGS.map((r) => {
            const actual = r === "AA-" && assumption.base === null && assumption.spreads["AA-"] === 0 && aaMinus;
            const value = estimatedYield(r, yieldBase);
            return (
              <div key={r} className={`rounded border px-1 py-1 ${actual ? "border-slate-900 bg-slate-50" : "border-slate-100"}`}>
                <div className="text-xs text-slate-500">{r}</div>
                <div className="text-sm font-semibold">{value === null ? "-" : `${value.toFixed(2)}%`}</div>
                <div className="text-[10px] text-slate-400">{actual ? "실측" : "추정"}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        {KINDS.map((k) => (
          <button
            key={k.key}
            onClick={() => setEnabled((s) => ({ ...s, [k.key]: !s[k.key] }))}
            className={`flex items-center gap-1 rounded-full border px-2 py-1 ${enabled[k.key] ? k.chip : "bg-white text-slate-400"}`}
          >
            <span className={`h-2 w-2 rounded-full ${enabled[k.key] ? k.dot : "bg-slate-300"}`} />
            {k.label}
          </button>
        ))}
        <label className="flex items-center gap-1 pl-2 text-slate-500">
          <input type="checkbox" checked={allRatings} onChange={(e) => setAllRatings(e.target.checked)} />
          회사채 BBB+ 이하·무등급 포함
        </label>
      </div>

      {error && <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {loading && !data && (
        <div className="rounded border bg-white p-6 text-center text-sm text-slate-500">
          DART에서 만기·공시 정보를 모으는 중입니다(처음 한 번은 전체 기준 1~2분 걸릴 수 있습니다)…
        </div>
      )}

      {data && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button className="rounded border px-2 py-1 hover:bg-slate-100" onClick={() => move(-1)} aria-label="이전 달">◀</button>
                <div className="w-28 text-center text-lg font-semibold sm:w-32">{cursor.year}년 {cursor.month + 1}월</div>
                <button className="rounded border px-2 py-1 hover:bg-slate-100" onClick={() => move(1)} aria-label="다음 달">▶</button>
                <button className="whitespace-nowrap rounded border px-2 py-1 text-sm hover:bg-slate-100" onClick={goToday}>오늘</button>
              </div>
              <div className="text-xs text-slate-500">
                이 달 {monthEvents.length}건{monthMaturity ? ` · 만기 ${fmtEok(monthMaturity)}원` : ""}
              </div>
            </div>

            <div className="overflow-hidden rounded-lg border bg-white">
              <div className="grid grid-cols-7 border-b bg-slate-50 text-center text-xs text-slate-500">
                {WEEKDAYS.map((w, i) => (
                  <div key={w} className={`py-1 ${i === 0 ? "text-rose-500" : i === 6 ? "text-blue-500" : ""}`}>{w}</div>
                ))}
              </div>
              <div className="grid grid-cols-7">
                {cells.map((d) => {
                  const key = toKey(d);
                  const inMonth = d.getMonth() === cursor.month;
                  const evs = byDate.get(key) ?? [];
                  const isToday = key === today;
                  const isSel = key === selected;
                  return (
                    <button
                      key={key}
                      onClick={() => setSelected(isSel ? null : key)}
                      className={`min-h-[64px] min-w-0 border-b border-r p-1 text-left align-top sm:min-h-[96px] ${inMonth ? "bg-white" : "bg-slate-50 text-slate-400"} ${isSel ? "ring-2 ring-inset ring-slate-900" : ""} hover:bg-slate-50`}
                    >
                      <div className="flex items-center justify-between">
                        <span className={`text-xs ${isToday ? "rounded-full bg-slate-900 px-1.5 text-white" : ""}`}>{d.getDate()}</span>
                        {evs.length > 0 && <span className="text-[10px] text-slate-400 sm:hidden">{evs.length}</span>}
                      </div>
                      {/* 좁은 화면: 점, 넓은 화면: 칩 */}
                      <div className="mt-1 flex flex-wrap gap-0.5 sm:hidden">
                        {evs.slice(0, 6).map((e) => (
                          <span key={e.id} className={`h-1.5 w-1.5 rounded-full ${kindMeta[kindOf(e)]?.dot}`} />
                        ))}
                      </div>
                      <div className="mt-1 hidden space-y-0.5 sm:block">
                        {evs.slice(0, 3).map((e) => (
                          <div
                            key={e.id}
                            className={`truncate rounded border px-1 text-[11px] leading-4 ${kindMeta[kindOf(e)]?.chip}`}
                            title={`${e.title} ${fmtEok(e.amount)}`}
                          >
                            {e.shinhan ? "★" : ""}
                            {e.company}{" "}
                            {e.type === "disclosure" ? e.category : e.type === "rating" ? "등급뉴스" : fmtEok(e.amount) || e.category}
                          </div>
                        ))}
                        {evs.length > 3 && <div className="text-[10px] text-slate-500">+{evs.length - 3}건</div>}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div ref={listRef} className="scroll-mt-14 rounded-lg border bg-white p-3">
              <div className="mb-1 flex items-center justify-between">
                <h3 className="text-sm font-semibold">
                  {selected ? `${selected} 일정` : `${cursor.year}년 ${cursor.month + 1}월 전체 일정`} ({listEvents.length}건)
                </h3>
                {selected && (
                  <button className="text-xs text-slate-500 hover:underline" onClick={() => setSelected(null)}>월 전체 보기</button>
                )}
              </div>
              <ul>
                {listEvents.map((e) => (
                  <EventRow key={e.id} e={e} />
                ))}
                {!listEvents.length && <li className="py-4 text-center text-sm text-slate-400">표시할 일정이 없습니다</li>}
              </ul>
            </div>
          </div>

          <aside className="min-w-0 space-y-3">
            <div className="rounded-lg border bg-white p-3">
              <h3 className="mb-1 text-sm font-semibold">다가오는 만기 (180일 이내)</h3>
              <ul>
                {upcoming.map((e) => {
                  const d = daysUntil(e.date);
                  return (
                    <li key={e.id} className="flex items-center gap-2 border-t py-1.5 text-sm first:border-t-0">
                      <span className={`w-14 flex-none rounded px-1 text-center text-xs font-medium ${d <= 90 ? "bg-rose-100 text-rose-700" : "bg-amber-100 text-amber-700"}`}>
                        D-{d}
                      </span>
                      <button className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => {
                        const dt = new Date(e.date);
                        setCursor({ year: dt.getFullYear(), month: dt.getMonth() });
                        setSelected(e.date);
                      }}>
                        {e.shinhan ? "★ " : ""}{e.company} {e.category}
                      </button>
                      <span className="flex-none text-xs text-slate-600">{fmtEok(e.amount)}</span>
                    </li>
                  );
                })}
                {!upcoming.length && <li className="py-2 text-sm text-slate-400">없음</li>}
              </ul>
              <p className="mt-1 text-[11px] text-slate-400">D-90 이내 빨강 · ★ 신한투자증권 주관 참여</p>
            </div>

            <div className="rounded-lg border bg-white p-3">
              <h3 className="mb-1 text-sm font-semibold">신용등급 뉴스 (최근 6개월)</h3>
              <ul className="max-h-64 overflow-y-auto">
                {ratingNews.map((e) => (
                  <li key={e.id} className="border-t py-1.5 text-sm first:border-t-0">
                    <a href={e.url} target="_blank" rel="noreferrer" className="hover:underline">{e.title}</a>
                    <div className="text-xs text-slate-500">
                      <span className={e.tone === "risk" ? "text-rose-600" : e.tone === "opportunity" ? "text-emerald-600" : ""}>
                        {e.tone === "risk" ? "▼ 하향·부정" : e.tone === "opportunity" ? "▲ 상향·긍정" : "• 유지·기타"}
                      </span>{" "}
                      · {e.date} · {e.company}
                    </div>
                  </li>
                ))}
                {!ratingNews.length && <li className="py-2 text-sm text-slate-400">없음</li>}
              </ul>
              <p className="mt-1 text-[11px] text-slate-400">뉴스 제목 기준 자동 선별 — 확정 등급은 평가사 공시로 확인하세요</p>
            </div>

            <div className="rounded-lg border bg-white p-3">
              <h3 className="mb-1 text-sm font-semibold">최근 30일 영업기회·리스크 공시</h3>
              <ul>
                {recent.map((e) => (
                  <li key={e.id} className="border-t py-1.5 text-sm first:border-t-0">
                    <div className="flex items-center gap-1">
                      <span className={`h-2 w-2 flex-none rounded-full ${kindMeta[e.tone]?.dot}`} />
                      <a href={e.url} target="_blank" rel="noreferrer" className="truncate hover:underline" title={e.title}>
                        {e.company} · {e.title}
                      </a>
                    </div>
                    <div className="pl-3 text-xs text-slate-500">{e.date} · {e.category}</div>
                  </li>
                ))}
                {!recent.length && <li className="py-2 text-sm text-slate-400">없음</li>}
              </ul>
            </div>

            <div className="rounded-lg border bg-white p-3">
              <h3 className="mb-1 text-sm font-semibold">신종자본증권 미상환 ({data.hybrids.length}건)</h3>
              <p className="mb-1 text-[11px] text-slate-500">
                만기는 30년이지만 실질 상환은 콜(통상 발행 후 2~5년)과 금리 스텝업 시점에 결정됩니다. 콜 일정은 DART API에 없어 공시 원문 확인이 필요합니다.
              </p>
              <ul className="max-h-64 overflow-y-auto">
                {data.hybrids.map((h, i) => (
                  <li key={`${h.issuerKey}-${h.issueDate}-${i}`} className="flex justify-between gap-2 border-t py-1 text-xs first:border-t-0">
                    <span className="truncate" title={`${h.group} · ${h.issuer}`}>{h.issuer}</span>
                    <span className="flex-none text-slate-600">
                      {h.issueDate.slice(0, 7)} 발행 · {fmtEok(h.amount)} · {h.coupon ?? "-"}%
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </aside>
        </div>
      )}

      {data && (
        <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
          <li>회사채·CP 만기는 DART 정기보고서(최근 결산일) 기준입니다. CP·전단채는 결산일 이후 새로 발행된 물량이 빠져 있습니다.</li>
          <li>메자닌 일정은 CB·BW·EB 발행결정 공시(최근 6년)의 만기·전환청구 시작일입니다. 투자자 조기상환청구(풋) 일정은 공시 원문을 확인하세요.</li>
          <li>신용등급 뉴스는 네이버 뉴스 제목에 회사명과 등급 변동 표현이 함께 있는 기사입니다(신용평가사는 무료 API가 없음).</li>
          <li>공시 분류(영업기회·리스크·참고)는 보고서명 기준 자동 분류입니다. 지주사가 낸 "자회사의 주요경영사항"은 지주사 이름으로 표시됩니다.</li>
        </ul>
      )}
    </div>
  );
}
