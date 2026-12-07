async function request(path, options) {
  const res = await fetch(`/api${path}`, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error || `요청 실패 (HTTP ${res.status})`);
  }
  return body;
}

export const api = {
  health: () => request("/health"),

  searchCorps: (q) => request(`/companies/search?q=${encodeURIComponent(q)}`),
  listCompanies: () => request("/companies"),
  addCompany: (payload) =>
    request("/companies", { method: "POST", body: JSON.stringify(payload) }),
  removeCompany: (corpCode) => request(`/companies/${corpCode}`, { method: "DELETE" }),

  // withEbitda: 사업보고서 원문에서 감가상각비를 읽어 EBITDA를 붙인다(첫 조회가 느려 상세 페이지에서만 사용).
  getFinancials: (corpCode, years = 3, withEbitda = false) =>
    request(`/financials/${corpCode}?years=${years}${withEbitda ? "&withEbitda=1" : ""}`),
  getQuarterlyFinancials: (corpCode, count = 4) =>
    request(`/financials/${corpCode}/quarterly?count=${count}`),
  getFinancialAnalysis: (corpCode, years = 5, quarters = 4) =>
    request(`/financials/${corpCode}/analysis?years=${years}&quarters=${quarters}`),

  getCompanyProfile: (corpCode) => request(`/company-profile/${corpCode}`),

  // 그룹 계열사 미상환 회사채(DART 채무증권 발행실적). refresh=true면 서버 캐시를 무시하고 다시 조회.
  getGroupBonds: (group, refresh = false) =>
    request(`/bonds?group=${encodeURIComponent(group)}${refresh ? "&refresh=1" : ""}`),

  // 영업기회 캘린더: 회사채·CP·메자닌 만기 + 최근 공시 이벤트. group="전체"면 담당업체 전체.
  getCalendar: (group = "전체", refresh = false) =>
    request(`/calendar?group=${encodeURIComponent(group)}${refresh ? "&refresh=1" : ""}`),

  // 한국은행 ECOS 시장금리. 서버에 ECOS_API_KEY가 없으면 configured=false.
  getMarketRates: () => request("/rates"),

  getAllNews: () => request("/news/all"),
  getCompanyNews: (corpName, display = 20) =>
    request(`/news/${encodeURIComponent(corpName)}?display=${display}`),
};
