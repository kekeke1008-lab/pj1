import { searchNews } from "./naverService.js";

// 신용평가사는 무료 API가 없어, 네이버 뉴스에서 "신용등급·등급전망 변동" 기사를 골라 알림으로 쓴다.
// 정밀도를 위해 '제목'에 회사명과 등급 변동 표현이 모두 있는 기사만 남긴다.

const CACHE_TTL_MS = 60 * 60 * 1000;
const LOOKBACK_DAYS = 183;
const cache = new Map();

const RATING_WORD = /신용등급|등급\s?전망|신용도|회사채\s?등급|기업어음\s?등급|CP\s?등급|등급/;
const ACTION = /상향|하향|강등|올려|올렸|내려|내렸|부정적|긍정적|안정적|워치|감시\s?대상|검토\s?대상|조정|상승|하락|유지|부여/;
const DOWN = /하향|강등|내려|내렸|부정적|하락/;
const UP = /상향|올려|올렸|긍정적|상승/;
// 신용등급이 아닌 '등급' 기사
const NOT_CREDIT = /ESG|안전\s?등급|에너지\s?효율|등급제|한우|관람\s?등급|위험\s?등급|내진|청렴|동반성장|평가\s?등급\s?S/;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// 뉴스에서 쓰는 다른 표기
const ALIASES = {
  "CJ ENM": ["CJ ENM", "CJENM"],
  "CJ CGV": ["CJ CGV", "CGV"],
  씨제이올리브영: ["올리브영"],
  한국항공우주: ["한국항공우주", "KAI"],
  CJ푸드빌: ["CJ푸드빌", "푸드빌"],
  한국도레이첨단소재: ["도레이첨단소재"],
};

function nameMatcher(name) {
  // 일반 단어와 겹치거나 계열사 이름의 앞부분인 경우는 더 엄격하게
  if (name === "CJ" || name === "CJ(주)") {
    return /CJ(㈜|\(주\)|그룹|지주)|(^|[^A-Za-z])CJ(?=[,·…]|\s+(신용|등급|회사채))/;
  }
  if (name === "대상") {
    return /(?<!(평가|지원|적용|점검|검토|조사|감시|관리|심사|인상|부과|제외|수사)\s?)(^|[\s[(·,'"“‘])대상(㈜|\(주\)|홀딩스|그룹)?(?=[\s,·'"’”…]|의|은|이\s|$)(?!\s?(기업|업체|회사|종목|채권|은행|증권|확대|선정|포함))/;
  }
  const list = (ALIASES[name] ?? [name]).map(escapeRe).join("|");
  return new RegExp(`(?<![A-Za-z가-힣])(${list})(?![A-Za-z])`);
}

export function matchRatingNews(name, title) {
  if (!RATING_WORD.test(title) || !ACTION.test(title) || NOT_CREDIT.test(title)) return null;
  if (!nameMatcher(name).test(title)) return null;
  const down = DOWN.test(title);
  const up = UP.test(title);
  return down ? "risk" : up ? "opportunity" : "info";
}

const kstDate = (pubDate) => {
  const t = Date.parse(pubDate);
  return Number.isNaN(t) ? null : new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10);
};

async function load(keys, names) {
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10);
  const events = [];
  const seen = new Set();
  // 네이버 검색 API 초당 호출 제한을 피해 3개씩 나눠 호출
  for (let i = 0; i < names.length; i += 3) {
    const batch = names.slice(i, i + 3);
    const results = await Promise.allSettled(
      batch.map((n) => searchNews(keys.clientId, keys.clientSecret, `${(ALIASES[n] ?? [n])[0]} 신용등급`, 50))
    );
    results.forEach((r, idx) => {
      const name = batch[idx];
      if (r.status !== "fulfilled") return;
      for (const item of r.value) {
        const tone = matchRatingNews(name, item.title);
        const date = kstDate(item.pubDate);
        if (!tone || !date || date < since || seen.has(item.link)) continue;
        seen.add(item.link);
        events.push({
          id: `r-${name}-${item.link}`,
          date,
          type: "rating",
          category: "신용등급 뉴스",
          tone,
          title: item.title,
          company: name,
          url: item.link,
        });
      }
    });
    if (i + 3 < names.length) await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return events;
}

/** 회사명 목록의 최근 6개월 신용등급 뉴스. 1시간 캐시. 네이버 키가 없으면 빈 목록. */
export function getRatingNews(keys, names, { refresh = false } = {}) {
  if (!keys?.clientId || !keys?.clientSecret) return Promise.resolve([]);
  const key = [...names].sort().join(",");
  const hit = cache.get(key);
  if (!refresh && hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit.promise;
  const promise = load(keys, names).catch((err) => {
    cache.delete(key);
    console.error(`[등급뉴스] 조회 실패: ${err.message}`);
    return [];
  });
  cache.set(key, { fetchedAt: Date.now(), promise });
  return promise;
}
