// 등급별 회사채 3년 금리 추정: AA- 3년 민평(한국은행 ECOS 실측) + 등급별 가산폭(가정).
// 다른 등급과 개별 민평은 무료 API가 없어 추정치다. 가산폭은 회사채 만기 페이지의 '민평 가정'에서 바꿀 수 있고
// 이 브라우저에 저장되며, 캘린더도 같은 값을 쓴다.
export const FALLBACK_BASE = 4.392; // ECOS AA- 3년 민평 2026-12-04 (ECOS 키가 없을 때)

export const DEFAULT_ASSUMPTION = {
  base: null, // null이면 ECOS 자동값, 숫자면 사용자가 입력한 값
  spreads: { AAA: -40, "AA+": -25, AA: -12.5, "AA-": 0, "A+": 40, A: 75, "A-": 140, "BBB+": 300 },
};

const STORAGE_KEY = "bonds.assumption.v2";

export function loadAssumption() {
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

export function saveAssumption(a) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(a));
  } catch {
    // 무시
  }
}

export function estimatedYield(rating, assumption) {
  if (!rating || !(rating in assumption.spreads)) return null;
  return assumption.base + assumption.spreads[rating] / 100;
}
