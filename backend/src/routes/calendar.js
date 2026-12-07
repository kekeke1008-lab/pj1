import { Router } from "express";
import { listCompanies } from "../services/companiesStore.js";
import { getGroupBonds } from "../services/bondService.js";
import { getGroupEvents } from "../services/eventService.js";
import { getRatingNews } from "../services/ratingNewsService.js";
import { ALL_GROUPS } from "./bonds.js";

// 그룹 하나의 만기 일정(회사채·CP) + 공시 이벤트 + 메자닌 일정을 캘린더 이벤트 형식으로 만든다.
async function loadGroup(apiKey, naverKeys, group, companies, refresh) {
  const [bonds, ev] = await Promise.all([
    getGroupBonds(apiKey, companies, { refresh }),
    getGroupEvents(apiKey, companies, { refresh }),
  ]);
  const events = [];
  for (const b of bonds.bonds) {
    events.push({
      id: `b-${b.issuerKey}-${b.issueDate}-${b.maturityDate}-${b.offering}`,
      date: b.maturityDate,
      type: "bond",
      category: "회사채 만기",
      tone: "opportunity",
      title: `${b.issuer} 회사채 만기`,
      company: b.issuer,
      amount: b.amount,
      rating: b.rating,
      shinhan: /신한/.test(b.managers ?? ""),
      detail: [b.offering, b.rating && `등급 ${b.rating}`, b.coupon !== null && `쿠폰 ${b.coupon}%`, `발행 ${b.issueDate}`,
        b.fxConverted && "외화(환산액)", b.managers && `주관 ${b.managers}`].filter(Boolean).join(" · "),
    });
  }
  for (const s of bonds.shortTerm) {
    events.push({
      id: `s-${s.issuer}-${s.maturityDate}-${s.kind}`,
      date: s.maturityDate,
      type: "shortTerm",
      category: `${s.kind} 만기`,
      tone: "opportunity",
      title: `${s.issuer} ${s.kind} 만기${s.count > 1 ? ` (${s.count}건)` : ""}`,
      company: s.issuer,
      amount: s.amount,
      detail: `${s.asOf ?? ""} 결산 기준 잔존분 · 이후 발행분은 미반영`,
    });
  }
  for (const e of ev.events) events.push(e);

  // 등급 뉴스 대상 = 등록 업체 + 회사채를 발행한 국내 계열사(예: CJ CGV)
  const tracked = companies.map((c) => c.corpName);
  const squash = (s) => s.replace(/\(주\)|\s/g, "");
  const known = new Set(tracked.map(squash));
  const issuers = [...new Set(bonds.bonds.map((b) => b.issuer))].filter(
    (n) => !known.has(squash(n)) && /[가-힣]|^CJ [A-Z]{2,4}$/.test(n) && !/^한국항공우주/.test(n)
  );
  events.push(...(await getRatingNews(naverKeys, [...tracked, ...issuers], { refresh })));
  return {
    events: events.map((e) => ({ ...e, group })),
    hybrids: bonds.hybrids.map((h) => ({ ...h, group })),
    lookbackFrom: ev.lookbackFrom,
    fetchedAt: [bonds.fetchedAt, ev.fetchedAt].sort()[0],
  };
}

export function calendarRouter({ dartApiKey, naverClientId, naverClientSecret }) {
  const naverKeys = { clientId: naverClientId, clientSecret: naverClientSecret };
  const router = Router();

  // GET /api/calendar?group=전체|그룹명[&refresh=1]
  router.get("/", async (req, res) => {
    if (!dartApiKey) {
      return res.status(400).json({ error: "DART_API_KEY가 설정되지 않았습니다 (.env 확인)" });
    }
    const group = String(req.query.group || ALL_GROUPS);
    const refresh = req.query.refresh === "1";
    const all = listCompanies();
    const groupNames = group === ALL_GROUPS ? [...new Set(all.map((c) => c.group))] : [group];
    if (!all.some((c) => groupNames.includes(c.group))) {
      return res.status(404).json({ error: `등록된 '${group}' 계열사가 없습니다` });
    }
    try {
      // 네이버 뉴스 호출 제한 때문에 그룹을 하나씩 처리한다(DART 결과는 그룹별 캐시).
      const results = [];
      for (const g of groupNames) {
        results.push(await loadGroup(dartApiKey, naverKeys, g, all.filter((c) => c.group === g), refresh));
      }
      res.json({
        group,
        groups: groupNames,
        fetchedAt: results.map((r) => r.fetchedAt).sort()[0],
        lookbackFrom: results[0]?.lookbackFrom,
        events: results.flatMap((r) => r.events).sort((a, b) => a.date.localeCompare(b.date)),
        hybrids: results.flatMap((r) => r.hybrids),
      });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  return router;
}
