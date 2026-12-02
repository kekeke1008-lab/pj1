import { Router } from "express";
import { listCompanies } from "../services/companiesStore.js";
import { getGroupBonds } from "../services/bondService.js";

export function bondsRouter({ dartApiKey }) {
  const router = Router();

  // GET /api/bonds?group=CJ그룹[&refresh=1]
  router.get("/", async (req, res) => {
    if (!dartApiKey) {
      return res.status(400).json({ error: "DART_API_KEY가 설정되지 않았습니다 (.env 확인)" });
    }
    const group = String(req.query.group ?? "");
    const companies = listCompanies().filter((c) => c.group === group);
    if (!companies.length) {
      return res.status(404).json({ error: `등록된 '${group}' 계열사가 없습니다` });
    }
    try {
      const data = await getGroupBonds(dartApiKey, companies, { refresh: req.query.refresh === "1" });
      res.json({ group, ...data });
    } catch (err) {
      res.status(502).json({ error: err.message });
    }
  });

  return router;
}
