import AdmZip from "adm-zip";

// EBITDA = 영업이익 + 감가상각비 + 무형자산상각비.
// 감가상각비는 DART 표준 재무제표 API에는 없고(회사가 현금흐름표에 따로 표시한 경우만 존재),
// 사업보고서 원문의 주석(XBRL 태그)에 들어 있어서 원문 문서를 받아 해당 태그를 읽는다.
// 사업보고서 1건에는 당기·전기 2개 연도가 들어 있다. 단, 이 주석 태그는 최근 사업보고서
// (확인 결과 FY2025 제출분)부터 달려 있고 FY2024 이전 보고서에는 없다. 이전 연도는 본문 텍스트에
// 연결/개별 표가 뒤섞여 있어 값을 잘못 읽을 위험이 커서, 신뢰할 수 있는 최근 2개 연도만 제공한다.

const DART_BASE = "https://opendart.fss.or.kr/api";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const cache = new Map(); // key -> { fetchedAt, promise }

const TAG = /<T[EU]\b([^>]*)>([^<]*)</g;
const ATTR = /(\w+)="([^"]*)"/g;

const WANTED = {
  "ifrs-full_DepreciationPropertyPlantAndEquipment": "ppe",
  "ifrs-full_DepreciationInvestmentProperty": "investmentProperty",
  "ifrs-full_DepreciationRightofuseAssets": "rightOfUse",
  "ifrs-full_AmortisationIntangibleAssetsOtherThanGoodwill": "intangible",
  "ifrs-full_DepreciationAndAmortisationExpense": "total",
  "ifrs-full_AmortisationExpense": "intangibleAlt",
  "ifrs-full_DepreciationExpense": "ppeAlt",
  "ifrs-full_AdjustmentsForDepreciationExpense": "cfDepreciation",
  "ifrs-full_AdjustmentsForAmortisationExpense": "cfAmortisation",
};

async function findAnnualReportNo(apiKey, corpCode, fiscalYear) {
  const url = new URL(`${DART_BASE}/list.json`);
  url.searchParams.set("crtfc_key", apiKey);
  url.searchParams.set("corp_code", corpCode);
  url.searchParams.set("bgn_de", `${fiscalYear + 1}0101`);
  url.searchParams.set("end_de", `${fiscalYear + 1}0630`);
  url.searchParams.set("pblntf_ty", "A");
  const json = await (await fetch(url)).json();
  return (json.list ?? []).find((i) => i.report_nm?.startsWith("사업보고서"))?.rcept_no ?? null;
}

async function downloadReportXml(apiKey, rceptNo) {
  const url = new URL(`${DART_BASE}/document.xml`);
  url.searchParams.set("crtfc_key", apiKey);
  url.searchParams.set("rcept_no", rceptNo);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`문서 다운로드 실패: HTTP ${res.status}`);
  const zip = new AdmZip(Buffer.from(await res.arrayBuffer()));
  const main = zip.getEntries().sort((a, b) => b.header.size - a.header.size)[0];
  return main.getData().toString("utf-8");
}

/**
 * 일부 회사는 같은 표 안에서도 태그의 ADECIMAL을 0으로 잘못 달아 두어(표 단위는 백만원) 그대로 읽으면
 * 값이 100만 분의 1로 줄어든다. 보고서에서 가장 많이 쓰인 음수 ADECIMAL을 표 단위로 보고 ADECIMAL이
 * 0/누락인 값에 같은 단위를 적용한다.
 */
function modalDecimals(entries) {
  const counts = new Map();
  for (const e of entries) if (Number.isFinite(e.decimals) && e.decimals < 0) counts.set(e.decimals, (counts.get(e.decimals) ?? 0) + 1);
  let best = 0;
  let bestN = 0;
  for (const [d, n] of counts) if (n > bestN) [best, bestN] = [d, n];
  return best;
}

const toWon = (e, fallbackDecimals) => {
  const d = Number.isFinite(e.decimals) && e.decimals < 0 ? e.decimals : fallbackDecimals;
  return e.value * 10 ** -d;
};

/** 원문에서 (연결/개별, 연도)별 감가·상각 관련 사실값을 뽑는다. 금액은 원 단위. */
export function parseDepreciationFacts(content) {
  const entries = [];
  TAG.lastIndex = 0;
  let m;
  while ((m = TAG.exec(content)) !== null) {
    const attrs = {};
    ATTR.lastIndex = 0;
    let a;
    while ((a = ATTR.exec(m[1])) !== null) attrs[a[1]] = a[2];

    const key = WANTED[attrs.ACODE];
    if (!key) continue;
    const ctx = attrs.ACONTEXT ?? "";
    // 연결/개별 구분 축 하나뿐인 합계 값만 사용한다(자산 종류별 세부 값은 제외).
    if ((ctx.match(/Axis/g) ?? []).length !== 1) continue;
    const period = ctx.match(/^[CP]FY(\d{4})dFY/);
    if (!period) continue;
    const fsDiv = ctx.includes("ConsolidatedMember") ? "CFS" : ctx.includes("SeparateMember") ? "OFS" : null;
    if (!fsDiv) continue;

    const digits = m[2].replace(/[^\d.]/g, "");
    if (!digits) continue;
    entries.push({ key, bucketKey: `${fsDiv}|${period[1]}`, value: Number(digits), decimals: Number(attrs.ADECIMAL) });
  }
  const fallback = modalDecimals(entries);
  const facts = {}; // "CFS|2025" -> { ppe, rightOfUse, ... }
  for (const e of entries) {
    const bucket = (facts[e.bucketKey] ??= {});
    bucket[e.key] ??= toWon(e, fallback);
  }
  return facts;
}

function totalDepreciation(f) {
  const parts =
    (f.ppe ?? f.ppeAlt ?? 0) + (f.investmentProperty ?? 0) + (f.rightOfUse ?? 0) + (f.intangible ?? f.intangibleAlt ?? 0);
  if (parts > 0) return parts;
  const cf = (f.cfDepreciation ?? 0) + (f.cfAmortisation ?? 0);
  if (cf > 0) return cf;
  return f.total > 0 ? f.total : null;
}

async function loadDepreciationByYear(apiKey, corpCode, latestYear) {
  const result = { CFS: {}, OFS: {} };
  const rceptNo = await findAnnualReportNo(apiKey, corpCode, latestYear);
  if (!rceptNo) return result;

  const facts = parseDepreciationFacts(await downloadReportXml(apiKey, rceptNo));
  for (const [k, f] of Object.entries(facts)) {
    const [fsDiv, year] = k.split("|");
    const total = totalDepreciation(f);
    if (total !== null) result[fsDiv][year] = total;
  }
  return result;
}

/** { CFS: {2025: 원, 2024: 원, ...}, OFS: {...} } — 24시간 캐시(동일 요청은 진행 중인 작업을 공유) */
export function getDepreciationByYear(apiKey, corpCode, latestYear) {
  const key = `${corpCode}:${latestYear}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit.promise;

  const promise = loadDepreciationByYear(apiKey, corpCode, latestYear).catch((err) => {
    cache.delete(key); // 실패는 캐시하지 않는다
    throw err;
  });
  cache.set(key, { fetchedAt: Date.now(), promise });
  return promise;
}

/** 연간 재무 배열(연결 또는 개별)에 감가상각비·EBITDA를 붙인다. 원문에서 못 찾으면 현금흐름표 값으로 보완. */
export function attachEbitda(years, depreciationByYear) {
  return years.map((y) => {
    if (y.error) return y;
    const da = depreciationByYear?.[String(y.year)] ?? y.cfDepreciation ?? null;
    if (da === null || y.operatingProfit === undefined) return y;
    return { ...y, depreciationAmortization: da, ebitda: y.operatingProfit + da };
  });
}

// ---------------------------------------------------------------- 분기·반기(중간기) 감가상각비
// 중간기 보고서의 주석 태그는 누적(연초~분기말) 값에 'A'가 붙은 기간코드를 쓴다:
//   FQA = 1분기, HYA = 반기(상반기 누적), TQA = 3분기(1~3분기 누적)  (A 없는 FQ/HY/TQ는 해당 분기 단독 값)
// 연결/개별 구분 축 이외의 축(자산 종류 등)이 붙은 세부 값은 제외하고 합계 값만 쓴다.
const INTERIM_CODES = {
  "ifrs-full_DepreciationPropertyPlantAndEquipment": "ppe",
  "ifrs-full_DepreciationExpense": "ppeAlt",
  "ifrs-full_DepreciationInvestmentProperty": "investmentProperty",
  "ifrs-full_DepreciationRightofuseAssets": "rightOfUse",
  "ifrs-full_AmortisationIntangibleAssetsOtherThanGoodwill": "intangible",
  "ifrs-full_AmortisationExpense": "intangibleAlt",
};
const INTERIM_MONTH = { FQ: "03", HY: "06", TQ: "09" };

/** { "CFS|2026.06|C": {ppe, ...} } — 당기(C)·전기(P) 누적값, 금액은 원 단위 */
export function parseInterimDepreciationFacts(content) {
  const entries = [];
  TAG.lastIndex = 0;
  let m;
  while ((m = TAG.exec(content)) !== null) {
    const attrs = {};
    ATTR.lastIndex = 0;
    let a;
    while ((a = ATTR.exec(m[1])) !== null) attrs[a[1]] = a[2];
    const key = INTERIM_CODES[attrs.ACODE];
    if (!key) continue;
    const ctx = attrs.ACONTEXT ?? "";
    const period = ctx.match(/^([CP])FY(\d{4})d(FQ|HY|TQ)A_/);
    if (!period) continue;
    const otherAxes = ctx.replace(/ConsolidatedAndSeparateFinancialStatementsAxis/g, "").match(/Axis/g) ?? [];
    if (otherAxes.length) continue;
    const fsDiv = ctx.includes("ConsolidatedMember") ? "CFS" : ctx.includes("SeparateMember") ? "OFS" : null;
    if (!fsDiv) continue;
    const digits = m[2].replace(/[^\d.]/g, "");
    if (!digits) continue;
    entries.push({
      key,
      bucketKey: `${fsDiv}|${period[2]}.${INTERIM_MONTH[period[3]]}|${period[1]}`,
      value: Number(digits),
      decimals: Number(attrs.ADECIMAL),
    });
  }
  // 표 단위 보정에는 세부(자산 종류별) 값까지 포함해 가장 흔한 ADECIMAL을 본다.
  const fallback = modalDecimals(entries.concat(scanAllDecimals(content)));
  const facts = {};
  for (const e of entries) {
    const bucket = (facts[e.bucketKey] ??= {});
    bucket[e.key] ??= toWon(e, fallback);
  }
  return facts;
}

/** 세부 값(축이 여러 개 붙은 값)의 ADECIMAL도 단위 추정에 쓰기 위해 감가상각 관련 태그의 ADECIMAL만 훑는다. */
function scanAllDecimals(content) {
  const out = [];
  TAG.lastIndex = 0;
  let m;
  while ((m = TAG.exec(content)) !== null) {
    if (!/ACODE="ifrs-full_Depreciation|ACODE="ifrs-full_Amortisation/.test(m[1])) continue;
    const d = /ADECIMAL="(-?\d+)"/.exec(m[1]);
    if (d) out.push({ decimals: Number(d[1]) });
  }
  return out;
}

async function findInterimReportNo(apiKey, corpCode, year, month) {
  const url = new URL(`${DART_BASE}/list.json`);
  url.searchParams.set("crtfc_key", apiKey);
  url.searchParams.set("corp_code", corpCode);
  url.searchParams.set("bgn_de", `${year}0101`);
  url.searchParams.set("end_de", `${year + 1}1231`);
  url.searchParams.set("pblntf_ty", "A");
  url.searchParams.set("page_count", "100");
  const json = await (await fetch(url)).json();
  const label = `(${year}.${month})`;
  // 정정공시가 있으면 가장 최근(목록 첫 번째) 것을 쓴다.
  return (json.list ?? []).find((i) => /(분기|반기)보고서/.test(i.report_nm) && i.report_nm.includes(label))?.rcept_no ?? null;
}

function interimTotal(f) {
  if (!f) return null;
  const ppe = f.ppe ?? f.ppeAlt ?? 0;
  const intangible = f.intangible ?? f.intangibleAlt ?? 0;
  const total = ppe + (f.investmentProperty ?? 0) + (f.rightOfUse ?? 0) + intangible;
  return total > 0 ? total : null;
}

const interimCache = new Map();

/** 해당 중간기 보고서의 누적 감가상각비 합계(원). { CFS: 원|null, OFS: 원|null } */
export function getInterimDepreciation(apiKey, corpCode, year, month) {
  const key = `${corpCode}:${year}.${month}`;
  const hit = interimCache.get(key);
  if (hit) return hit;
  const promise = (async () => {
    const rceptNo = await findInterimReportNo(apiKey, corpCode, year, month);
    if (!rceptNo) return { CFS: null, OFS: null, rceptNo: null };
    const facts = parseInterimDepreciationFacts(await downloadReportXml(apiKey, rceptNo));
    const pick = (div) => interimTotal(facts[`${div}|${year}.${month}|C`]);
    return { CFS: pick("CFS"), OFS: pick("OFS"), rceptNo };
  })().catch((err) => {
    interimCache.delete(key);
    throw err;
  });
  interimCache.set(key, promise);
  return promise;
}
