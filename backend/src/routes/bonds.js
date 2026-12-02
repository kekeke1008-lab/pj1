import { Router } from "express";
import { listCompanies } from "../services/companiesStore.js";
import { getGroupBonds } from "../services/bondService.js";

export const ALL_GROUPS = "전체";

// 그룹 하나의 결과에 그룹명을 붙인다(전체 보기에서 그룹별로 나눠 보기 위함).
async function loadGroup(dartApiKey, group, companies, refresh) {
  const data = await getGroupBonds(dartApiKey, companies, { refresh });
  return {
    ...data,
    bonds: data.bonds.map((b) => ({ ...b, group })),
    balances: data.balances.map((b) => ({ ...b, group })),
  };
}

export function bondsRouter({ dartApiKey }) {
  const router = Router();

  // GET /api/bonds?group=CJ그룹[&refresh=1]   (group=전체 → 담당업체 전체)
  router.get("/", async (req, res) => {
    if (!dartApiKey) {
      return res.status(400).json({ error: "DART_API_KEY가 설정되지 않았습니다 (.env 확인)" });
    }
    const group = String(req.query.group ?? "");
    const refresh = req.query.refresh === "1";
    const all = listCompanies();
    const groupNames = group === ALL_GROUPS ? [...new Set(all.map((c) => c.group))] : [group];
    if (!all.some((c) => groupNames.includes(c.group))) {
      return res.status(404).json({ error: `등록된 '${group}' 계열사가 없습니다` });
    }
    try {
      // 그룹 단위로 조회해 그룹별 캐시를 재사용한다(DART 호출 부담 때문에 2개 그룹씩).
      const results = [];
      for (let i = 0; i < groupNames.length; i += 2) {
        const batch = groupNames.slice(i, i + 2);
        results.push(
          ...(await Promise.all(
            batch.map((g) => loadGroup(dartApiKey, g, all.filter((c) => c.group === g), refresh))
          ))
        );
      }
      const bonds = results
        .flatMap((r) => r.bonds)
        .sort((a, b) => a.maturityDate.localeCompare(b.maturityDate) || a.issuer.localeCompare(b.issuer));
      res.json({
        group,
        groups: groupNames,
        fetchedAt: results.map((r) => r.fetchedAt).sort()[0],
        companies: results.flatMap((r) => r.companies),
        issuerRatings: Object.assign({}, ...results.map((r) => r.issuerRatings)),
        bonds,
        balances: results.flatMap((r) => r.balances),
      });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  return router;
}
