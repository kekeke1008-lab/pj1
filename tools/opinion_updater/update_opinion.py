"""의견서(Word) 재무표 최신 연도 갱신 도구.

원본 문서는 건드리지 않고 복사본을 열어, 문서 안의 재무 관련 표(주요 재무정보, 재무안정성 지표,
현금흐름)에 DART 최신 연도 값을 한 행(열) 추가하고 가장 오래된 연도를 밀어낸다. 문서 서식은
셀 안의 텍스트만 교체해 그대로 유지한다. 서술(문단) 텍스트는 건드리지 않는다.

  python update_opinion.py <원본.docx> <출력.docx> <corpCode> [최근연도]

안전장치
- 표의 연결/개별 구분은 라벨이 아니라 '기존 최신 연도 숫자가 DART 값과 일치하는지'로 검증한다.
  일치하지 않으면(다른 기준·다른 회사·이미 수정된 숫자 등) 그 표는 수정하지 않고 변경내역에 남긴다.
- 이미 최신 연도가 들어 있는 표는 건너뛴다(여러 번 실행해도 안전).
- 정의를 DART로 재현할 수 없는 열(예: 구조화 문서의 CAPEX)은 "-"로 두고 변경내역에 남긴다.
"""
import json
import math
import os
import re
import shutil
import subprocess
import sys

import win32com.client

import period_tables as pt_mod
from common import clean, collect_tables, eok_int, fmt_eok, fmt_ratio, parse_num, read_grid, set_cell

LF = chr(10)
_T0 = __import__('time').time()


def tick(msg):
    print(f'[{__import__("time").time() - _T0:6.0f}s] {msg}', file=sys.stderr, flush=True)

BACKEND = os.path.normpath(os.path.join(os.path.dirname(__file__), "..", "..", "backend"))


# ----------------------------------------------------------------- 데이터 준비
def load_data(corp_code, latest_year, from_year, interim_labels, out_json):
    cmd = ["node", "scripts/export-period-data.mjs", corp_code, out_json, str(latest_year), str(from_year),
           ",".join(interim_labels)]
    r = subprocess.run(cmd, cwd=BACKEND, capture_output=True, text=True, encoding="utf-8")
    if r.returncode != 0:
        raise RuntimeError(f"데이터 내보내기 실패: {r.stderr or r.stdout}")
    return json.load(open(out_json, encoding="utf-8"))


def ratios(row):
    """안정성 지표 4종(부채비율, 차입금의존도, 차입금/EBITDA, 순차입금/EBITDA)."""
    def pct(a, b):
        return None if a is None or not b else a / b * 100

    def mult(a, b):
        return None if a is None or not b or b <= 0 else a / b

    return {
        "부채비율": pct(row.get("totalLiabilities"), row.get("totalEquity")),
        "차입금의존도": pct(row.get("grossBorrowings"), row.get("totalAssets")),
        "차입금/EBITDA": mult(row.get("grossBorrowings"), row.get("ebitda")),
        "순차입금/EBITDA": mult(row.get("netBorrowings"), row.get("ebitda")),
    }


# ----------------------------------------------------------------- 표 종류별 갱신
class Updater:
    def __init__(self, data, latest_year, log):
        self.data = data
        self.latest = latest_year
        self.prev = latest_year - 1
        self.log = log

    def row(self, basis, year):
        return self.data.get(basis, {}).get(str(year))

    # ---- 주요 재무정보 (연도 행 × 지표 열)
    # 레이아웃 A: 첫 열('구분')에 연도가 있는 표 / 레이아웃 B: '결산' 열에 연도가 있고 첫 열에 연결·개별 그룹이 병합된 요약표
    def update_main_financials(self, tid, table):
        cells, texts = read_grid(table)
        nrows = max(r for r, _ in cells)
        ncols = max(c for _, c in cells)
        norm = lambda t: re.sub(r"\s+", "", t)
        name_by_col = {c: norm(texts[(1, c)]) for c in range(1, ncols + 1) if (1, c) in texts}
        header = {n: c for c, n in name_by_col.items()}
        year_col = header.get("결산", 1)
        data_cols = list(range(year_col, ncols + 1))
        year_rows = [r for r in range(2, nrows + 1) if re.fullmatch(r"\d{4}", texts.get((r, year_col), ""))]
        if not year_rows:
            return self.log.append(f"[{tid}] 주요 재무정보: 연도 행을 찾지 못해 건너뜀")
        first_year = int(texts[(year_rows[0], year_col)])
        if first_year == self.latest:
            return self.log.append(f"[{tid}] 주요 재무정보: 이미 {self.latest}년이 있어 건너뜀")
        if first_year != self.prev:
            return self.log.append(f"[{tid}] 주요 재무정보: 최신 행이 {first_year}년이라 건너뜀(기대 {self.prev}년)")

        asset_col = header.get("총자산") or header.get("자산총계")
        sales_col = header.get("매출액")
        if not asset_col or not sales_col:
            return self.log.append(f"[{tid}] 주요 재무정보: 총자산·매출액 열을 찾지 못해 건너뜀")

        # 연결/개별 판정: 최신 행의 총자산·매출액이 어느 기준 DART 값과 맞는지로 확인(라벨에 의존하지 않음)
        basis = None
        a = parse_num(texts[(year_rows[0], asset_col)])
        s = parse_num(texts[(year_rows[0], sales_col)])
        for cand in ("CFS", "OFS"):
            ref = self.row(cand, self.prev)
            if ref and a is not None and s is not None                     and abs(a - eok_int(ref["totalAssets"])) <= 1 and abs(s - eok_int(ref["revenue"])) <= 1:
                basis = cand
                break
        if basis is None:
            return self.log.append(f"[{tid}] 주요 재무정보: {self.prev}년 숫자가 DART 연결/개별 어느 쪽과도 일치하지 않아 수정 안 함")
        new = self.row(basis, self.latest)
        if not new:
            return self.log.append(f"[{tid}] 주요 재무정보: DART {self.latest}년 {basis} 데이터가 없어 건너뜀")

        field_by_name = {
            "총자산": "totalAssets", "자산총계": "totalAssets", "자기자본": "totalEquity", "자본총계": "totalEquity",
            "유형자산": "propertyPlantEquipment", "총차입금": "grossBorrowings", "순차입금": "netBorrowings",
            "현금성자산": "cashEquivalents", "현금성": "cashEquivalents", "매출액": "revenue",
            "영업이익": "operatingProfit", "당기순익": "netIncome", "순이익": "netIncome", "EBITDA": "ebitda",
        }
        new_row, unfilled = {}, []
        for c in data_cols:
            name = name_by_col.get(c, "")
            if c == year_col:
                new_row[c] = str(self.latest)
            elif name in field_by_name:
                new_row[c] = fmt_eok(new.get(field_by_name[name]))
            elif name == "순차입금/EBITDA":
                new_row[c] = fmt_ratio(ratios(new)["순차입금/EBITDA"])
            else:
                new_row[c] = "-"  # 정의를 DART로 재현할 수 없는 열(예: 구조화 문서의 CAPEX)
                unfilled.append(texts.get((1, c), name))

        old_rows = [{c: texts.get((r, c), "") for c in data_cols} for r in year_rows]
        dropped = old_rows[-1][year_col]
        merged = [new_row] + old_rows[:-1]
        for r, values in zip(year_rows, merged):
            for c, text in values.items():
                set_cell(cells[(r, c)], text)
        label = "연결" if basis == "CFS" else "개별"
        self.log.append(
            f"[{tid}] 주요 재무정보({label}): {self.latest}년 행 추가, {dropped}년 행 제거"
            + (f" / 미기입 열: {', '.join(unfilled)}" if unfilled else "")
        )

    # ---- 재무안정성 지표 (지표 행 × 연도 열, 연결/개별 그룹)
    def update_stability(self, tid, table):
        cells, texts = read_grid(table)
        nrows = max(r for r, _ in cells)
        year_cols = [c for (r, c), t in texts.items() if r == 1 and re.fullmatch(r"\d{4}", t)]
        year_cols.sort()
        if not year_cols:
            return self.log.append(f"[{tid}] 안정성 지표: 연도 열을 찾지 못해 건너뜀")
        first_year = int(texts[(1, year_cols[0])])
        if first_year == self.latest:
            return self.log.append(f"[{tid}] 안정성 지표: 이미 {self.latest}년이 있어 건너뜀")
        if first_year != self.prev:
            return self.log.append(f"[{tid}] 안정성 지표: 최신 열이 {first_year}년이라 건너뜀(기대 {self.prev}년)")

        group = None
        plans = []  # (basis, metric, [(row, col)])
        for r in range(2, nrows + 1):
            row_cols = sorted(c for (rr, c) in cells if rr == r)
            vals = [texts[(r, c)] for c in row_cols]
            if len(row_cols) == len(year_cols) + 2:  # 그룹 라벨(연결/개별) 포함 행
                group, metric, nums = vals[0], vals[1], row_cols[2:]
            elif len(row_cols) == len(year_cols) + 1:  # 그룹 라벨이 위 행과 병합된 행
                metric, nums = vals[0], row_cols[1:]
            else:
                continue
            basis = "CFS" if "연결" in (group or "") else "OFS" if "개별" in (group or "") else None
            plans.append((basis, metric, [(r, c) for c in nums]))

        metrics = ("부채비율", "차입금의존도", "차입금/EBITDA", "순차입금/EBITDA")
        writes = []  # 검증을 모두 통과한 뒤에만 한꺼번에 쓴다(일부 그룹만 밀려 열이 어긋나는 것을 방지)
        for basis, metric, positions in plans:
            if basis is None or metric not in metrics:
                continue
            ref_prev, ref_new = self.row(basis, self.prev), self.row(basis, self.latest)
            if not ref_prev or not ref_new:
                return self.log.append(f"[{tid}] 안정성 지표({basis}): DART {self.prev}/{self.latest}년 데이터가 없어 수정 안 함")
            old_vals = [texts[p] for p in positions]
            # 부채비율·차입금의존도는 EBITDA 정의 차이가 없어 기존 최신 열 값으로 검증할 수 있다.
            if metric in ("부채비율", "차입금의존도"):
                expected = ratios(ref_prev)[metric]
                got = parse_num(old_vals[0])
                if got is None or abs(got - expected) > 0.15:
                    return self.log.append(
                        f"[{tid}] 안정성 지표({basis}) {metric}: {self.prev}년 값 {old_vals[0]}이 DART 계산값 "
                        f"{fmt_ratio(expected)}과 달라 이 표는 수정 안 함"
                    )
            merged = [fmt_ratio(ratios(ref_new)[metric])] + old_vals[:-1]
            writes.extend(zip(positions, merged))

        if not writes:
            return self.log.append(f"[{tid}] 안정성 지표: 갱신할 지표 행을 찾지 못해 건너뜀")
        for pos, text in writes:
            set_cell(cells[pos], text)
        for i, c in enumerate(year_cols):
            set_cell(cells[(1, c)], str(self.latest - i))
        self.log.append(
            f"[{tid}] 안정성 지표(연결·개별): {self.latest}년 열 추가, {first_year - len(year_cols) + 1}년 열 제거"
        )

    # ---- 현금흐름 (연도 행 × 현금흐름 항목)
    def update_cashflow(self, tid, table):
        cells, texts = read_grid(table)
        nrows = max(r for r, _ in cells)
        year_rows = [r for r in range(1, nrows + 1) if re.fullmatch(r"\d{4}\.\d{2}", texts.get((r, 1), ""))]
        if not year_rows:
            return self.log.append(f"[{tid}] 현금흐름: 연도 행을 찾지 못해 건너뜀")
        first_year = int(texts[(year_rows[0], 1)][:4])
        if first_year == self.latest:
            return self.log.append(f"[{tid}] 현금흐름: 이미 {self.latest}년이 있어 건너뜀")
        if first_year != self.prev:
            return self.log.append(f"[{tid}] 현금흐름: 최신 행이 {first_year}년이라 건너뜀(기대 {self.prev}년)")

        # 열 순서: 연도, 기초현금, 영업CF, 법인세, 투자CF, Capex, 재무CF, 이자지급, 순CF, 기말현금
        cols = {"begin": 2, "op": 3, "tax": 4, "inv": 5, "capex": 6, "fin": 7, "int": 8, "net": 9, "end": 10}
        if max(c for (r, c) in cells if r == year_rows[0]) != 10:
            return self.log.append(f"[{tid}] 현금흐름: 열 구성이 예상(10열)과 달라 수정 안 함")

        basis = None
        for cand in ("CFS", "OFS"):
            ref = self.row(cand, self.prev)
            if ref and ref.get("operatingCF") is not None:
                got = parse_num(texts[(year_rows[0], cols["op"])])
                if got is not None and abs(got - eok_int(ref["operatingCF"])) <= 1:
                    basis = cand
                    break
        if basis is None:
            return self.log.append(f"[{tid}] 현금흐름: {self.prev}년 영업CF가 DART 연결/개별 어느 쪽과도 일치하지 않아 수정 안 함")
        new = self.row(basis, self.latest)
        if not new or any(new.get(k) is None for k in ("operatingCF", "investingCF", "financingCF", "cashBeginning", "cashEnding")):
            return self.log.append(f"[{tid}] 현금흐름: DART {self.latest}년 현금흐름 데이터가 부족해 건너뜀")

        net = new["operatingCF"] + new["investingCF"] + new["financingCF"]
        values = {
            1: f"{self.latest}.12",
            cols["begin"]: fmt_eok(new["cashBeginning"]),
            cols["op"]: fmt_eok(new["operatingCF"]),
            cols["tax"]: fmt_eok(-new["taxPaid"]) if new.get("taxPaid") is not None else "-",
            cols["inv"]: fmt_eok(new["investingCF"]),
            cols["capex"]: fmt_eok(-new["capex"]) if new.get("capex") is not None else "-",
            cols["fin"]: fmt_eok(new["financingCF"]),
            cols["int"]: fmt_eok(-new["interestPaid"]) if new.get("interestPaid") is not None else "-",
            cols["net"]: fmt_eok(net),
            cols["end"]: fmt_eok(new["cashEnding"]),
        }
        old_rows = [{c: texts[(r, c)] for c in range(1, 11)} for r in year_rows]
        dropped = old_rows[-1][1]
        merged = [values] + old_rows[:-1]
        for r, row_values in zip(year_rows, merged):
            for c, text in row_values.items():
                set_cell(cells[(r, c)], text)
        label = "연결" if basis == "CFS" else "개별"
        note = ""
        prev_end = parse_num(old_rows[0][cols["end"]])
        new_begin = parse_num(values[cols["begin"]])
        if prev_end is not None and new_begin is not None and abs(prev_end - new_begin) > 1:
            # 보고서가 전기 수치를 재작성(매각예정 분류 등)하면 당기 기초현금이 전기 기말현금과 달라진다.
            note = (f" / 주의: {self.latest}년 기초현금({values[cols['begin']]})이 {self.prev}년 기말현금({old_rows[0][cols['end']]})과 "
                    f"다름 — {self.latest}년 사업보고서의 재작성 수치")
        self.log.append(f"[{tid}] 현금흐름({label}): {self.latest}.12 행 추가, {dropped} 행 제거{note}")


def classify(texts):
    """표 종류 판별."""
    row1 = [t for (r, c), t in texts.items() if r == 1]
    all_text = list(texts.values())
    if "구분" in row1 and "총자산" in row1 and "EBITDA" in row1 or ("자산총계" in row1 and "EBITDA" in row1 and "구분" in row1):
        return "main"
    if "부채비율" in all_text and "차입금의존도" in all_text and "순차입금/EBITDA" in all_text:
        return "stability"
    if "연도별" in row1 and any("기초" in t for t in row1) and any("영업" in t for t in row1):
        return "cashflow"
    return None


def main():
    src, dst, corp = sys.argv[1], sys.argv[2], sys.argv[3]
    latest = int(sys.argv[4]) if len(sys.argv) > 4 else __import__("datetime").date.today().year - 1
    os.makedirs(os.path.dirname(os.path.abspath(dst)), exist_ok=True)
    shutil.copy2(src, dst)  # 원본은 그대로 두고 복사본만 수정

    log = []
    app = win32com.client.DispatchEx("Word.Application")
    app.Visible = False
    app.DisplayAlerts = 0
    try:
        doc = app.Documents.Open(os.path.abspath(dst), ReadOnly=False, AddToRecentFiles=False)
        doc.TrackRevisions = False

        tick('문서 열기 완료')
        # 1) 표 분류: 기간(행)별 재무표 / 연도 행 표(기존 방식) / 그 외
        ptables, legacy = [], []
        for tid, table in collect_tables(doc):
            try:
                cells, texts = read_grid(table)
                pt = pt_mod.PTable.detect(tid, table, cells, texts)
                if pt:
                    ptables.append(pt)
                else:
                    kind = classify(texts)
                    if kind:
                        legacy.append((tid, table, kind))
            except Exception as e:
                log.append(f"(p.?) [{tid}] 분석 중 오류로 건너뜀: {e}")

        tick(f'표 분류 완료: 기간표 {len(ptables)}개, 연도행 표 {len(legacy)}개')
        # 2) 필요한 기간의 DART 데이터 내려받기
        years, interim = set(), set()
        for pt in ptables:
            for row in pt.rows:
                if row["label"]:
                    _, y, mo = row["label"]
                    years.add(y)
                    if mo != 12:
                        interim.add(f"{y}.{mo:02d}")
        for mo in ("03", "06", "09"):
            interim.add(f"{latest + 1}.{mo}")
        from_year = max(min(years | {latest - 5}), 2015)  # DART 전자공시 재무제표 API는 2015년부터 제공
        tmp_json = os.path.join(os.environ.get("TEMP", "."), f"opinion_data_{corp}.json")
        raw = load_data(corp, latest, from_year, sorted(interim), tmp_json)
        tick('DART 데이터 로드 완료')
        data = pt_mod.Data(raw)
        legacy_data = {"CFS": raw["annual"]["CFS"], "OFS": raw["annual"]["OFS"]}

        # 3) 기간표: 기준 판정 -> 검증 표본 -> 신뢰 판정 -> 새 행
        trust = pt_mod.Trust()
        usable = []
        doc_current = max((pt.rows[0]["label"][1] for pt in ptables if pt.rows and pt.rows[0]["label"]), default=latest)
        for pt in ptables:
            before = len(log)
            if not pt.blocked and pt.rows[0]["label"][1] < doc_current - 1:
                pt.blocked = f"최신 행({pt.rows[0]['text']})이 문서 기준 시점({doc_current})보다 오래된 과거 이력 표로 판단해 수정 안 함"
            pt.calibrate(data)
            if pt.blocked:
                log.append(f"[{pt.tid}] 기간별 재무표: {pt.blocked}")
            else:
                trust.add(pt.basis, pt.samples(data))
                pt_mod.check_ratio_columns(pt, data)
                usable.append(pt)
            pt.log_range = (before, len(log))
        for pt in usable:
            before = len(log)
            rows = pt_mod.build_new_rows(pt, data, trust, latest, log.append)
            if rows:
                pt_mod.apply_rows(pt, rows)
                label = "연결" if pt.basis == "CFS" else "개별"
                msg = (f"[{pt.tid}] 기간별 재무표({label}): 행 갱신 — "
                       f"기존 {', '.join(pt.old_labels)} → 새 {', '.join(pt.new_labels)} "
                       f"(기존 유지 행: {', '.join(str(y) for y in pt.kept_years) or '없음'})")
                log.append(msg)
                for col, why in pt.notes.items():
                    log.append(f"    · '{clean(col)}' 열 \"-\" 처리: {why}")
                for info in pt.info:
                    log.append(f"    · {info}")
            pt.log_range = (before, len(log))

        tick('기간표 갱신 완료')
        # 4) 연도 행 표(CJ 방식)
        up = Updater(legacy_data, latest, log)
        for tid, table, kind in legacy:
            before = len(log)
            try:
                {"main": up.update_main_financials, "stability": up.update_stability, "cashflow": up.update_cashflow}[kind](tid, table)
            except Exception as e:
                log.append(f"[{tid}] 처리 중 오류로 건너뜀: {e}")
            if len(log) > before:
                try:
                    page = table.Range.Information(3)
                except Exception:
                    page = "?"
                for i in range(before, len(log)):
                    log[i] = f"(p.{page}) " + log[i]
        # 기간표 로그에도 쪽 번호
        for pt in ptables:
            b, e = getattr(pt, "log_range", (0, 0))
            if e > b:
                try:
                    page = pt.table.Range.Information(3)
                except Exception:
                    page = "?"
                log[b] = f"(p.{page}) " + log[b]
        doc.Save()
        doc.Close(False)
    finally:
        app.Quit()

    log_path = os.path.splitext(dst)[0] + "_변경내역.txt"
    header = [
        f"원본: {os.path.basename(src)}",
        f"결과: {os.path.basename(dst)}",
        f"기준: DART {latest}년 사업보고서 + {latest + 1}년 최신 분기·반기보고서 (회사코드 {corp})",
        "수정 범위: 표 수치만 (서술 문단은 수정하지 않음)",
        "",
        "[산출 기준]",
        "- 총차입금 = 단기·장기차입금 + 사채 + 리스부채 / 현금성자산 = 현금및현금성자산 + 단기금융상품 / 순차입금 = 총차입금 - 현금성자산",
        "- EBITDA = 영업이익 + 감가상각비·무형자산상각비(사업보고서·분기/반기보고서 주석, 사용권자산·투자부동산 상각 포함). 중간기는 연초 누적.",
        "- 중간기 행의 손익·EBITDA·Capex는 연초부터의 누적값, 성장률은 자산·자본은 직전 연말 대비, 매출은 전년 동기 누적 대비.",
        "- 기존 행은 글자 그대로 한 칸씩 이동하고, 새로 생기는 행만 DART 값으로 채움. 기존 행에서 재현되지 않는 열은 \"-\"로 두고 사유를 기록.",
        "- DART 최신 공시는 과거 수치가 재작성(정정)된 경우가 있어 기존 행 숫자와 일부 다를 수 있음.",
        "- 억원 단위 반올림 차이로 기존 행과 ±1 차이가 날 수 있음.",
        "- 문서의 서술 문단과 DART로 재현할 수 없는 표(사업부문별 매출, 여신·CE 현황 등)는 수정하지 않음.",
        "",
        "[표별 처리 결과]",
    ]
    open(log_path, "w", encoding="utf-8").write(LF.join(header + log) + LF)
    print(LF.join(log))
    print("변경내역:", log_path)


if __name__ == "__main__":
    main()
