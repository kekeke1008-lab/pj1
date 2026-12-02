// 의견서 갱신용: 한 회사의 연결/개별 연간 재무 데이터를 앱과 동일한 로직으로 계산해 JSON으로 내보낸다.
//   node scripts/export-company-data.mjs <corpCode> <출력파일.json> [최근연도(기본: 작년)]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { getAnnualFinancialsBoth } from "../src/services/dartService.js";
import { getDepreciationByYear, attachEbitda } from "../src/services/dartEbitdaService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const [corpCode, outFile, yearArg] = process.argv.slice(2);
if (!corpCode || !outFile) {
  console.error("사용법: node scripts/export-company-data.mjs <corpCode> <출력파일.json> [최근연도]");
  process.exit(1);
}
const apiKey = process.env.DART_API_KEY;
if (!apiKey) {
  console.error("backend/.env에 DART_API_KEY가 없습니다.");
  process.exit(1);
}

const latestYear = Number(yearArg) || new Date().getFullYear() - 1;
const years = Array.from({ length: 6 }, (_, i) => latestYear - 5 + i); // 6개년(오래된 순)

const annual = await getAnnualFinancialsBoth(apiKey, corpCode, years);
const da = await getDepreciationByYear(apiKey, corpCode, latestYear).catch(() => ({ CFS: {}, OFS: {} }));

const result = { corpCode, latestYear, CFS: {}, OFS: {} };
for (const [key, list] of [
  ["CFS", attachEbitda(annual.cfs, da.CFS)],
  ["OFS", attachEbitda(annual.ofs, da.OFS)],
]) {
  for (const row of list) {
    if (row.error) continue;
    result[key][row.year] = row;
  }
}

fs.writeFileSync(outFile, JSON.stringify(result, null, 1), "utf-8");
console.log(
  `저장: ${outFile} (연결 ${Object.keys(result.CFS).length}개년, 개별 ${Object.keys(result.OFS).length}개년)`
);
