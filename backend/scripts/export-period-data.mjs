// 의견서 갱신용: 한 회사의 연간·중간기(분기/반기) 재무 데이터를 앱과 동일한 로직으로 계산해 JSON으로 내보낸다.
//   node scripts/export-period-data.mjs <corpCode> <출력.json> <최근연도> <시작연도> [중간기목록 예: 2025.06,2026.06]
// 결과: { corpCode, latestYear, annual: {CFS:{2025:{...}}, OFS}, interim: {CFS:{"2026.06":{...}}, OFS} }
//  - 중간기 손익·현금흐름·EBITDA는 연초부터의 누적 기준(DART 분기·반기보고서와 동일).
//  - priorRevenue = 전년 동기(연간은 전년도) 매출 — 매출 성장률 계산용.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { extractMetrics, fetchDivisionRows } from "../src/services/dartService.js";
import { getDepreciationByYear, getInterimDepreciation } from "../src/services/dartEbitdaService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, "..", ".env") });

const [corpCode, outFile, latestArg, fromArg, interimArg] = process.argv.slice(2);
if (!corpCode || !outFile || !latestArg || !fromArg) {
  console.error("사용법: node scripts/export-period-data.mjs <corpCode> <출력.json> <최근연도> <시작연도> [2025.06,2026.06]");
  process.exit(1);
}
const apiKey = process.env.DART_API_KEY;
if (!apiKey) {
  console.error("backend/.env에 DART_API_KEY가 없습니다.");
  process.exit(1);
}
const latestYear = Number(latestArg);
const fromYear = Number(fromArg);
const interimList = (interimArg ?? "").split(",").filter(Boolean);
const REPORT_CODE = { "03": "11013", "06": "11012", "09": "11014" };

// 보고서의 '전기(frmtrm_*)' 열을 당기 열처럼 바꿔 같은 추출 로직으로 전년 동기 지표를 얻는다.
const asPrior = (rows) =>
  rows.map((r) => ({ ...r, thstrm_amount: r.frmtrm_amount, thstrm_add_amount: r.frmtrm_add_amount }));

async function load(year, reportCode, fsDiv) {
  try {
    const rows = await fetchDivisionRows(apiKey, corpCode, year, reportCode, fsDiv);
    if (!rows.length) return null;
    return { ...extractMetrics(rows, true), priorRevenue: extractMetrics(asPrior(rows), false).revenue ?? null };
  } catch (e) {
    return null;
  }
}

const result = { corpCode, latestYear, annual: { CFS: {}, OFS: {} }, interim: { CFS: {}, OFS: {} } };
const da = await getDepreciationByYear(apiKey, corpCode, latestYear).catch(() => ({ CFS: {}, OFS: {} }));

for (const fsDiv of ["CFS", "OFS"]) {
  for (let y = fromYear; y <= latestYear; y++) {
    const m = await load(y, "11011", fsDiv);
    if (!m) continue;
    const noteDa = da[fsDiv]?.[String(y)];
    const dep = noteDa ?? m.cfDepreciation ?? null;
    if (dep !== null && m.operatingProfit !== undefined) {
      m.depreciationAmortization = dep;
      m.ebitda = m.operatingProfit + dep;
      m.ebitdaSource = noteDa ? "notes" : "cashflow";
    }
    result.annual[fsDiv][y] = m;
  }
  for (const label of interimList) {
    const [y, mm] = label.split(".");
    const m = await load(Number(y), REPORT_CODE[mm], fsDiv);
    if (!m) continue;
    const noteDa = (await getInterimDepreciation(apiKey, corpCode, Number(y), mm).catch(() => ({})))[fsDiv];
    const interimDa = noteDa ?? m.cfDepreciation ?? null; // 주석 태그가 없으면 현금흐름표 감가상각비(누적)로 보완
    if (interimDa !== null && m.operatingProfit !== undefined) {
      m.depreciationAmortization = interimDa;
      m.ebitda = m.operatingProfit + interimDa;
      m.ebitdaSource = noteDa != null ? "notes" : "cashflow";
    }
    result.interim[fsDiv][label] = m;
  }
}

fs.writeFileSync(outFile, JSON.stringify(result, null, 1), "utf-8");
const count = (o) => Object.keys(o).length;
console.log(
  `저장: ${outFile} (연결 연간 ${count(result.annual.CFS)}·중간기 ${count(result.interim.CFS)}, 개별 연간 ${count(result.annual.OFS)}·중간기 ${count(result.interim.OFS)})`
);
