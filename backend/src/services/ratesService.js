// 한국은행 ECOS 시장금리(일별, 통계표 817Y002). ECOS_API_KEY가 있으면 최신값을 읽고, 없으면 configured=false.
// 인증키 발급: https://ecos.bok.or.kr/api/

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const ITEMS = {
  aaMinus3y: ["010310000", "회사채 AA- 3년(민평)"],
  bbbMinus3y: ["010320000", "회사채 BBB- 3년"],
  ktb3y: ["010200000", "국고채 3년"],
  cp91: ["010503000", "CP 91일"],
};
let cache = null;

const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, "");
const dash = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

async function latest(apiKey, itemCode) {
  const to = new Date();
  const from = new Date(to.getTime() - 20 * 86400000); // 연휴를 고려해 20일
  const url = `https://ecos.bok.or.kr/api/StatisticSearch/${encodeURIComponent(apiKey)}/json/kr/1/30/817Y002/D/${ymd(from)}/${ymd(to)}/${itemCode}`;
  const json = await (await fetch(url)).json();
  if (json.RESULT) throw new Error(`ECOS 오류: ${json.RESULT.MESSAGE}`);
  const rows = json.StatisticSearch?.row ?? [];
  const last = rows[rows.length - 1];
  return last ? { value: Number(last.DATA_VALUE), date: dash(last.TIME) } : null;
}

async function load(apiKey) {
  const rates = {};
  for (const [key, [code, label]] of Object.entries(ITEMS)) {
    const v = await latest(apiKey, code);
    if (v) rates[key] = { ...v, label };
  }
  return { configured: true, source: "한국은행 ECOS", rates };
}

export function getMarketRates(apiKey) {
  if (!apiKey) return Promise.resolve({ configured: false, rates: {} });
  if (cache && Date.now() - cache.fetchedAt < CACHE_TTL_MS) return cache.promise;
  const promise = load(apiKey).catch((err) => {
    cache = null;
    return { configured: true, error: err.message, rates: {} };
  });
  cache = { fetchedAt: Date.now(), promise };
  return promise;
}
