import { callDart } from "./dartService.js";

// 그룹 계열사의 미상환 회사채 목록을 DART '채무증권 발행실적'(정기보고서별 발행 내역)에서 모은다.
// 지주사 보고서에는 종속회사(예: CJ CGV) 발행분도 함께 나와서, 앱에 등록되지 않은 계열사 회사채도 잡힌다.
// 같은 채권이 여러 보고서·여러 신고회사에 반복 기재되므로 (발행사, 발행일, 만기일, 공모/사모)로 묶고
// 가장 최근 결산일 기준 기재를 그 채권의 현재 상태로 쓴다.

const CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const cache = new Map(); // key -> { fetchedAt, promise }
const YEARS_BACK = 10; // 만기 10년 이내 회사채를 덮는다(그보다 긴 채권은 드물다)

function amount(str) {
  const n = Number(String(str ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

function coupon(str) {
  const m = String(str ?? "").match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function toDate(str) {
  const m = String(str ?? "").match(/(\d{4})[.\-/](\d{1,2})[.\-/](\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
}

// 발행사 표기 통일: "씨제이제일제당(주)", "CJ제일제당㈜", "CJ ENM*주1)", "CJ BIO AMERICA Inc." 등을 같은 키로 묶는다.
export function normalizeIssuer(name) {
  let s = String(name ?? "")
    .replace(/\*\s*주\s?\d\)?|\(\*\d?\)|\(주\d\)|\(舊.*?\)|\(구,.*?\)/g, "")
    .replace(/\(주\)|㈜|주식회사/g, "")
    .toUpperCase()
    .replace(/[^0-9A-Z가-힣]/g, "")
    .replace(/^씨제이/, "CJ")
    .replace(/이엔엠$/, "ENM")
    .replace(/씨지브이$/, "CGV");
  // 해외법인의 법인격 표기 차이(INC/LLC/CORPORATION 등)는 같은 회사로 본다.
  for (let i = 0; i < 3; i++) s = s.replace(/(CORPORATION|CORP|INC|LLC|LTD|LIMITED|COMPANY|CO)$/, "");
  return s;
}

// 화면 표시용 이름: "CJCGV" → "CJ CGV", "CJENM" → "CJ ENM". 영문 해외법인은 공시 원문 표기를 쓴다.
export function displayIssuer(key, raw = "") {
  if (key === "CJ") return "CJ(주)"; // 지주사
  if (/^CJ[A-Z]{2,4}$/.test(key)) return key.replace(/^CJ/, "CJ ");
  if (/^[A-Z0-9]{6,}$/.test(key) && raw) {
    return String(raw).replace(/\*\s*주\s?\d\)?|\(\*\d?\)|\(주\d\)/g, "").replace(/\s+/g, " ").trim();
  }
  return key;
}

// 국내 신용등급만 뽑는다("AA-(한국기업평가, ...)" → "AA-"). 해외 등급(S&P 등)·무등급은 null.
export function parseRating(str) {
  const s = String(str ?? "").trim();
  if (!s || s === "-" || /S&P|Moody|Fitch/i.test(s)) return null;
  const m = s.match(/^(AAA|AA[+-]?|A[+-]?|BBB[+-]?|BB[+-]?|B[+-]?)(?![A-Z])/);
  return m ? m[1] : null;
}

const isSenior = (kind) => /^회사채/.test(kind ?? "");
const isHybrid = (kind) => /신종자본|조건부자본/.test(kind ?? "");
const isShortTerm = (kind) => /기업어음|단기사채/.test(kind ?? "");
const isRepaid = (flag) => /상환/.test(flag ?? "") && !/미상환/.test(flag ?? "");

function reportPeriods(now = new Date()) {
  const year = now.getFullYear();
  const list = [];
  for (let y = year - YEARS_BACK; y <= year - 1; y++) list.push([y, "11011"]);
  for (const rc of ["11013", "11012", "11014"]) list.push([year, rc]);
  return list;
}

async function fetchIssuance(apiKey, corpCode, year, reportCode) {
  try {
    const json = await callDart("detScritsIsuAcmslt.json", {
      crtfc_key: apiKey,
      corp_code: corpCode,
      bsns_year: year,
      reprt_code: reportCode,
    });
    return json.list ?? [];
  } catch {
    return []; // 미제출 보고서 등은 건너뛴다
  }
}

// 가장 최근 정기보고서의 '회사채 미상환 잔액'(잔존만기 구간별) — 목록 누락 여부를 대조하는 데 쓴다.
async function fetchBalance(apiKey, corpCode, now = new Date()) {
  const year = now.getFullYear();
  const candidates = [
    [year, "11014"], [year, "11012"], [year, "11013"], [year - 1, "11011"], [year - 1, "11014"],
  ];
  for (const [y, rc] of candidates) {
    try {
      const json = await callDart("cprndNrdmpBlce.json", {
        crtfc_key: apiKey, corp_code: corpCode, bsns_year: y, reprt_code: rc,
      });
      const rows = json.list ?? [];
      if (!rows.length) continue;
      const pick = (r) => ({
        within1y: amount(r.yy1_below),
        y1to2: amount(r.yy1_excess_yy2_below),
        y2to3: amount(r.yy2_excess_yy3_below),
        y3to4: amount(r.yy3_excess_yy4_below),
        y4to5: amount(r.yy4_excess_yy5_below),
        y5to10: amount(r.yy5_excess_yy10_below),
        over10: amount(r.yy10_excess),
        total: amount(r.sm),
      });
      const byType = {};
      for (const r of rows) {
        const label = r.remndr_exprtn2 ?? "";
        const key = /공모/.test(label) ? "public" : /사모/.test(label) ? "private" : /합계/.test(label) ? "total" : null;
        if (key) byType[key] = pick(r);
      }
      return { asOf: rows[0].stlm_dt ?? null, ...byType };
    } catch {
      continue;
    }
  }
  return null;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    })
  );
  return out;
}

async function load(apiKey, companies) {
  const periods = reportPeriods();
  const jobs = companies.flatMap((c) => periods.map(([y, rc]) => ({ c, y, rc })));
  const results = await mapLimit(jobs, 4, ({ c, y, rc }) => fetchIssuance(apiKey, c.corpCode, y, rc));

  // 1) 기재 행 정리 (회사채·신종자본증권은 채권 단위로 묶고, CP·전단채는 따로 만기만 모은다)
  const records = [];
  const shortTermMap = new Map(); // "발행사|발행일|만기일|금액" -> 최신 기재
  const today = new Date().toISOString().slice(0, 10);
  results.forEach((rows, idx) => {
    const filer = jobs[idx].c.corpName;
    for (const r of rows) {
      const kind = r.scrits_knd_nm;
      if (isShortTerm(kind)) {
        const maturityDate = toDate(r.mtd);
        if (!maturityDate || maturityDate < today) continue;
        const issuer = normalizeIssuer(r.isu_cmpny);
        const key = [issuer, toDate(r.isu_de), maturityDate, amount(r.facvalu_totamt)].join("|");
        const prev = shortTermMap.get(key);
        if (!prev || (r.stlm_dt ?? "") > (prev.stlm_dt ?? "")) shortTermMap.set(key, { ...r, filer, issuer, maturityDate });
        continue;
      }
      if (!isSenior(kind) && !isHybrid(kind)) continue;
      const issuer = normalizeIssuer(r.isu_cmpny);
      const issueDate = toDate(r.isu_de);
      const maturityDate = toDate(r.mtd);
      if (!issuer || !issueDate || !maturityDate) continue;
      const asOf = r.stlm_dt ?? "";
      records.push({
        ...r, filer, issuer, issueDate, maturityDate, asOf,
        cls: isHybrid(kind) ? "hybrid" : "senior",
        rating: parseRating(r.evl_grad_instt),
      });
    }
  });

  // 2) 같은 채권 묶기: 발행사·공모/사모가 같고 발행일·만기일이 5일 이내로 같으면 같은 채권(기재 오차 흡수)
  const DAY = 86400000;
  const near = (a, b) => Math.abs(new Date(a) - new Date(b)) <= 5 * DAY;
  const groups = [];
  for (const r of records) {
    const g = groups.find(
      (x) => x.issuer === r.issuer && x.cls === r.cls && x.offering === (r.isu_mth_nm ?? "") &&
        near(x.issueDate, r.issueDate) && near(x.maturityDate, r.maturityDate)
    );
    if (g) g.items.push(r);
    else groups.push({ issuer: r.issuer, cls: r.cls, offering: r.isu_mth_nm ?? "", issueDate: r.issueDate, maturityDate: r.maturityDate, items: [r] });
  }

  // 3) 발행사 신용등급: 가장 최근 발행분 기재들의 다수결(보고서 오타 흡수)
  const ratingByIssuer = new Map();
  const byIssuer = new Map();
  for (const r of records) if (r.rating && r.cls === "senior") (byIssuer.get(r.issuer) ?? byIssuer.set(r.issuer, []).get(r.issuer)).push(r);
  for (const [issuer, list] of byIssuer) {
    const lastDate = list.reduce((m, r) => (r.issueDate > m ? r.issueDate : m), "");
    const votes = new Map();
    for (const r of list) if (r.issueDate === lastDate) votes.set(r.rating, (votes.get(r.rating) ?? 0) + 1);
    ratingByIssuer.set(issuer, [...votes].sort((a, b) => b[1] - a[1])[0][0]);
  }

  // 4) 상환·사명변경 판별 기준
  //  - 신고회사별 최신 결산일
  //  - (신고회사, 발행사)별로 최신 보고서가 그 발행사의 과거 연도 발행분까지 '누적 기재'하는지
  //    (CJ(주)처럼 당기 발행분만 적는 회사도 있어서 발행사 단위로 판단한다)
  const latestAsOf = new Map();
  for (const r of records) if (r.asOf > (latestAsOf.get(r.filer) ?? "")) latestAsOf.set(r.filer, r.asOf);
  const cumulative = new Set(); // "신고회사|발행사"
  for (const r of records) {
    if (r.asOf === latestAsOf.get(r.filer) && Number(r.issueDate.slice(0, 4)) < Number(r.asOf.slice(0, 4)) - 1) {
      cumulative.add(`${r.filer}|${r.issuer}`);
    }
  }
  const newest = [...latestAsOf.values()].sort().pop() ?? "";
  const staleBefore = newest ? `${Number(newest.slice(0, 4)) - 2}${newest.slice(4)}` : "";

  const bonds = [];
  const hybrids = [];
  for (const g of groups) {
    const items = g.items.sort((a, b) => b.asOf.localeCompare(a.asOf));
    const latest = items[0];
    if (isRepaid(latest.repy_at) || latest.maturityDate < today) continue;
    // 누적 기재하는 신고회사의 최신 보고서에서 빠진 채권 = 상환됐거나 발행사명이 바뀌어 다른 이름으로 기재됨
    const dropped = [...new Set(items.map((r) => r.filer))].some(
      (f) => cumulative.has(`${f}|${latest.issuer}`) && !items.some((r) => r.filer === f && r.asOf === latestAsOf.get(f))
    );
    // 2년 넘게 어떤 보고서에도 다시 나오지 않은 기재(옛 사명 등)는 현재 잔액으로 보지 않는다
    if (dropped || (staleBefore && latest.asOf < staleBefore)) continue;
    const amounts = new Set(items.map((r) => amount(r.facvalu_totamt)));
    const amt = amount(latest.facvalu_totamt);
    (g.cls === "hybrid" ? hybrids : bonds).push({
      issuer: displayIssuer(latest.issuer, latest.isu_cmpny),
      issuerKey: latest.issuer,
      issuerRaw: latest.isu_cmpny,
      filer: latest.filer,
      offering: latest.isu_mth_nm || "-",
      kind: latest.scrits_knd_nm,
      amount: amt,
      // 보고서마다 금액이 바뀌거나 억원 단위로 떨어지지 않는 채권 = 외화채(결산일 환율 환산)
      fxConverted: amounts.size > 1 || (amt !== null && amt % 1e8 !== 0),
      coupon: coupon(latest.intrt),
      issueDate: latest.issueDate,
      maturityDate: latest.maturityDate,
      // 신종자본증권은 자체 등급(선순위보다 낮음)을, 회사채는 발행사 등급을 쓴다
      rating: g.cls === "hybrid" ? latest.rating : ratingByIssuer.get(latest.issuer) ?? null,
      managers: (latest.mngt_cmpny ?? "").replace(/\s+/g, " ").trim(),
      asOf: latest.asOf || null,
    });
  }
  bonds.sort((a, b) => a.maturityDate.localeCompare(b.maturityDate) || a.issuer.localeCompare(b.issuer));
  hybrids.sort((a, b) => a.issueDate.localeCompare(b.issueDate));

  // CP·전단채: 최근 결산일 기준 잔존분의 만기를 발행사·만기일별로 합산(건수가 많아 개별 표시는 하지 않는다)
  const shortTermAgg = new Map();
  for (const r of shortTermMap.values()) {
    if (isRepaid(r.repy_at)) continue;
    const key = `${r.issuer}|${r.maturityDate}|${r.scrits_knd_nm}`;
    const a = shortTermAgg.get(key) ?? {
      issuer: displayIssuer(r.issuer, r.isu_cmpny), kind: /단기사채/.test(r.scrits_knd_nm) ? "전자단기사채" : "CP",
      maturityDate: r.maturityDate, amount: 0, count: 0, asOf: r.stlm_dt ?? null, filer: r.filer,
    };
    a.amount += amount(r.facvalu_totamt) ?? 0;
    a.count += 1;
    shortTermAgg.set(key, a);
  }
  const shortTerm = [...shortTermAgg.values()].sort((a, b) => a.maturityDate.localeCompare(b.maturityDate));

  const balances = await mapLimit(companies, 4, async (c) => ({
    corpCode: c.corpCode,
    corpName: c.corpName,
    balance: await fetchBalance(apiKey, c.corpCode),
  }));

  return {
    fetchedAt: new Date().toISOString(),
    companies: companies.map((c) => ({ corpCode: c.corpCode, corpName: c.corpName })),
    issuerRatings: Object.fromEntries([...ratingByIssuer].map(([k, v]) => [displayIssuer(k), v])),
    bonds,
    hybrids,
    shortTerm,
    balances,
  };
}

/** 그룹 계열사 미상환 회사채 + 잔존만기별 잔액. 12시간 캐시(같은 요청은 진행 중 작업 공유). */
export function getGroupBonds(apiKey, companies, { refresh = false } = {}) {
  const key = companies.map((c) => c.corpCode).sort().join(",");
  const hit = cache.get(key);
  if (!refresh && hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit.promise;
  const promise = load(apiKey, companies).catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, { fetchedAt: Date.now(), promise });
  return promise;
}
