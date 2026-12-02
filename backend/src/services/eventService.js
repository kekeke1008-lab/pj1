import { callDart } from "./dartService.js";

// RM 영업기회 캘린더용: 담당업체의 최근 공시를 영업기회/리스크 관점으로 분류하고,
// 메자닌(CB·BW·EB) 발행결정에서 만기·전환청구 시작 등 앞으로의 일정을 뽑는다.

const CACHE_TTL_MS = 3 * 60 * 60 * 1000; // 공시는 매일 올라오므로 3시간
const cache = new Map();
const LOOKBACK_MONTHS = 6;
const MEZZANINE_YEARS = 6;

// 보고서명 → 분류. 위에서부터 먼저 맞는 규칙을 쓴다. tone: opportunity(영업기회) | risk(리스크) | info(참고)
const RULES = [
  [/전환사채|신주인수권부사채|교환사채|자기전환사채/, "메자닌", "opportunity"],
  [/유상증자|무상증자|증권신고서|일괄신고|증권발행실적|사채권발행|신종자본/, "자금조달", "opportunity"],
  [/단기차입금증가|기업어음|단기사채/, "자금조달", "opportunity"],
  [/신규시설투자|시설외투자/, "시설투자", "opportunity"],
  [/타법인주식및출자증권취득|유형자산양수|영업양수|자산양수|주식교환|주식이전|공개매수/, "투자·M&A", "opportunity"],
  [/합병|분할|영업양도|유형자산양도|타법인주식및출자증권처분|자산양도/, "구조변경", "opportunity"],
  [/단일판매|공급계약/, "수주·계약", "opportunity"],
  [/채무보증|담보제공|금전대여|자금보충|채무인수/, "계열지원·보증", "risk"],
  [/소송|조회공시|감자|부도|회생|파산|관리종목|불성실|횡령|배임|영업정지|거래정지|감사의견|상장폐지|해산/, "리스크", "risk"],
  [/잠정\)?실적|매출액또는손익구조/, "실적", "info"],
  [/배당|자기주식|주식소각/, "주주환원", "info"],
  [/최대주주변경|대표이사변경|임원/, "지배구조", "info"],
  [/^(사업|반기|분기)보고서/, "정기보고서", "info"],
];

// 영업 판단에 쓸모가 적은 반복 공시
const NOISE = /대규모기업집단현황|동일인등출자계열회사|기업설명회|결산실적공시예고|대량보유상황|특정증권등소유상황|지급수단별|투자설명서|주주총회소집|정정명령|기타경영사항\(자율공시\)\(안내/;

export function classifyDisclosure(reportName) {
  const name = String(reportName ?? "").replace(/\s+/g, "");
  const clean = name.replace(/^\[[^\]]*\]/g, "");
  if (NOISE.test(clean)) return null;
  for (const [re, category, tone] of RULES) {
    if (re.test(clean)) return { category, tone, correction: /^\[(기재|첨부)정정\]/.test(name) };
  }
  return null; // 분류되지 않는 공시는 캘린더에 올리지 않는다
}

const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
const dash = (s) => (s && s.length === 8 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : s);

function koDate(str) {
  const m = String(str ?? "").match(/(\d{4})\D+(\d{1,2})\D+(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : null;
}

const num = (s) => {
  const n = Number(String(s ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) && String(s ?? "").match(/\d/) ? n : null;
};

const viewerUrl = (rceptNo) => `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${rceptNo}`;

async function fetchDisclosures(apiKey, corpCode, bgn, end) {
  const out = [];
  for (let page = 1; page <= 5; page++) {
    let json;
    try {
      json = await callDart("list.json", {
        crtfc_key: apiKey, corp_code: corpCode, bgn_de: bgn, end_de: end, page_no: page, page_count: 100,
      });
    } catch {
      break;
    }
    out.push(...(json.list ?? []));
    if (!json.total_page || page >= json.total_page) break;
  }
  return out;
}

const MEZZANINE_APIS = [
  ["cvbdIsDecsn.json", "CB"],
  ["bdwtIsDecsn.json", "BW"],
  ["exbdIsDecsn.json", "EB"],
];

async function fetchMezzanine(apiKey, corpCode, bgn, end) {
  const out = [];
  for (const [endpoint, type] of MEZZANINE_APIS) {
    try {
      const json = await callDart(endpoint, { crtfc_key: apiKey, corp_code: corpCode, bgn_de: bgn, end_de: end });
      for (const r of json.list ?? []) out.push({ ...r, mezzType: type });
    } catch {
      // 해당 종류 발행 이력 없음
    }
  }
  return out;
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
  const now = new Date();
  const end = ymd(now);
  const from = new Date(now);
  from.setMonth(from.getMonth() - LOOKBACK_MONTHS);
  const mezzFrom = new Date(now);
  mezzFrom.setFullYear(mezzFrom.getFullYear() - MEZZANINE_YEARS);
  const today = now.toISOString().slice(0, 10);

  const perCompany = await mapLimit(companies, 3, async (c) => ({
    c,
    disclosures: await fetchDisclosures(apiKey, c.corpCode, ymd(from), end),
    mezzanine: await fetchMezzanine(apiKey, c.corpCode, ymd(mezzFrom), end),
  }));

  const events = [];
  for (const { c, disclosures, mezzanine } of perCompany) {
    for (const d of disclosures) {
      const cls = classifyDisclosure(d.report_nm);
      if (!cls) continue;
      events.push({
        id: `d-${d.rcept_no}`,
        date: dash(d.rcept_dt),
        type: "disclosure",
        category: cls.category,
        tone: cls.tone,
        correction: cls.correction,
        title: String(d.report_nm).replace(/\s+/g, " ").trim(),
        company: c.corpName,
        corpCode: c.corpCode,
        url: viewerUrl(d.rcept_no),
      });
    }
    for (const m of mezzanine) {
      const amount = num(m.bd_fta);
      const base = {
        company: c.corpName,
        corpCode: c.corpCode,
        amount,
        url: viewerUrl(m.rcept_no),
        detail: [
          m.bd_knd, m.bdis_mthn && `${m.bdis_mthn}`, m.bd_intr_ex && `표면 ${m.bd_intr_ex}%`,
          m.bd_intr_sf && m.bd_intr_sf !== "-" && `만기 ${m.bd_intr_sf}%`,
          m.cv_prc && m.cv_prc !== "-" && `전환가 ${m.cv_prc}원`, m.rpmcmp && m.rpmcmp !== "-" && `인수 ${m.rpmcmp}`,
        ].filter(Boolean).join(" · "),
      };
      const tm = m.bd_tm ? `${m.bd_tm}회 ` : "";
      const maturity = koDate(m.bd_mtd);
      if (maturity && maturity >= today) {
        events.push({ ...base, id: `m-${m.rcept_no}-mtd`, date: maturity, type: "mezzanine", category: `${m.mezzType} 만기`,
          tone: "opportunity", title: `${tm}${m.mezzType} 만기` });
      }
      const convStart = koDate(m.cvrqpd_bgd ?? m.ex_prd_bgd ?? m.expd_bgd);
      if (convStart && convStart >= today) {
        events.push({ ...base, id: `m-${m.rcept_no}-cv`, date: convStart, type: "mezzanine", category: `${m.mezzType} 전환청구 시작`,
          tone: "info", title: `${tm}${m.mezzType} ${m.mezzType === "BW" ? "행사" : m.mezzType === "EB" ? "교환" : "전환"}청구 시작` });
      }
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date));
  return { fetchedAt: now.toISOString(), lookbackFrom: dash(ymd(from)), events };
}

/** 담당업체 공시 이벤트·메자닌 일정. 3시간 캐시. */
export function getGroupEvents(apiKey, companies, { refresh = false } = {}) {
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
