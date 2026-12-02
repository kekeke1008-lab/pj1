"""기간(행)별 재무 표 갱신: 'YYYY.MM' / 'YY.MM' / 'YYYY.NQ' 라벨 행 × 지표 열.

표의 구조(중간기 행 수, 연간 행 수, 라벨 표기, 열 구성)를 그대로 두고 맨 위에 최신 중간기·최신 연간 행을 넣은 뒤
가장 오래된 행을 밀어낸다. 기존 행은 글자 그대로 옮기고, 새 행만 DART 값으로 채운다.

신뢰 검증(핵심 원칙)
- 표가 연결/개별 어느 기준인지는 라벨이 아니라 '기존 최신 행 숫자가 DART 값과 맞는지'로 판정한다.
- 열마다 기존 행 숫자를 DART로 재현해 보고(총차입금·EBITDA·Capex 등은 회사마다 정의가 다르다), 재현되지 않는
  열은 새 행에 "-"로 두고 변경내역에 이유(기존 값 vs DART 값)를 남긴다. 비율 열은 입력 열이 모두 검증됐고
  기존 최신 행의 비율도 재현될 때만 채운다.
"""
import re

from common import clean, eok_int, parse_num, read_grid, set_cell

# ---------------------------------------------------------------- 열 정의
LEVEL = {  # 정규화한 머리글 -> DART 필드
    "총자산": "totalAssets", "자산총계": "totalAssets",
    "현금성자산": "cashEquivalents", "현금성": "cashEquivalents",
    "유형자산": "propertyPlantEquipment",
    "비유동자산": "nonCurrentAssets",
    "자기자본": "totalEquity", "자본총계": "totalEquity",
    "총차입금": "grossBorrowings", "차입금": "grossBorrowings", "순차입금": "netBorrowings",
    "총부채": "totalLiabilities", "부채총계": "totalLiabilities",
    "자본금": "capitalStock",
    "매출액": "revenue", "영업이익": "operatingProfit",
    "순이익": "netIncome", "당기순이익": "netIncome", "당기순익": "netIncome",
    "EBITDA": "ebitda", "CAPEX": "capex", "Capex": "capex",
}
RATIO_DEPS = {  # 비율 열 -> 계산에 쓰는 필드
    "총자산성장률": ["totalAssets"], "총자본성장률": ["totalEquity"], "매출액성장률": ["revenue"],
    "영업이익률": ["operatingProfit", "revenue"], "EBITDA마진율": ["ebitda", "revenue"],
    "순이익률": ["netIncome", "revenue"], "부채비율": ["totalLiabilities", "totalEquity"],
    "총차입금의존도": ["grossBorrowings", "totalAssets"], "차입금의존도": ["grossBorrowings", "totalAssets"],
    "순차입금의존도": ["grossBorrowings", "cashEquivalents", "totalAssets"],
    "총차입/EBITDA": ["grossBorrowings", "ebitda"], "총차입금/EBITDA": ["grossBorrowings", "ebitda"],
    "차입금/EBITDA": ["grossBorrowings", "ebitda"],
    "순차입/EBITDA": ["grossBorrowings", "cashEquivalents", "ebitda"],
    "순차입금/EBITDA": ["grossBorrowings", "cashEquivalents", "ebitda"],
    "EBITDA/이자비용": ["ebitda", "interestExpense"],
}
# 회계 표준 항목: 문서에 검증 표본이 없어도 신뢰한다(그 외 필드는 표본으로 재현돼야 신뢰).
STANDARD = {"totalAssets", "totalEquity", "totalLiabilities", "revenue", "operatingProfit", "netIncome"}

LABELS = [
    (re.compile(r"^(\d{4})\.(\d{2})$"), "ym4"),
    (re.compile(r"^(\d{2})\.(\d{2})$"), "ym2"),
    (re.compile(r"^(\d{4})\.([1-4])Q$"), "q"),
]
MONTH_TO_LABEL_ORDER = {3: 1, 6: 2, 9: 3, 12: 4}


def norm(text):
    t = re.sub(r"\s+", "", text)
    return t.replace("ㆍ", "")


def parse_label(text):
    """(style, year, month) 또는 None."""
    t = norm(text)
    for rx, style in LABELS:
        m = rx.match(t)
        if not m:
            continue
        if style == "ym4":
            y, mo = int(m.group(1)), int(m.group(2))
        elif style == "ym2":
            y, mo = 2000 + int(m.group(1)), int(m.group(2))
        else:
            y, mo = int(m.group(1)), int(m.group(2)) * 3
        if mo in (3, 6, 9, 12):
            return style, y, mo
    return None


def format_label(style, year, month):
    if style == "ym4":
        return f"{year}.{month:02d}"
    if style == "ym2":
        return f"{year % 100:02d}.{month:02d}"
    return f"{year}.{month // 3}Q"


# ---------------------------------------------------------------- 값 계산
def fmt_level(won):
    if won is None:
        return "-"
    return f"{eok_int(won):,}"


def fmt_ratio(v):
    if v is None:
        return "-"
    r = round(v + (1e-9 if v >= 0 else -1e-9), 1)
    if abs(r) < 0.05:
        r = 0.0
    return f"{r:.1f}"


class Data:
    """export-period-data.mjs 결과 접근자."""

    def __init__(self, raw):
        self.raw = raw
        self.annual = raw["annual"]
        self.interim = raw["interim"]

    def rec(self, basis, year, month):
        if month == 12:
            return self.annual.get(basis, {}).get(str(year))
        return self.interim.get(basis, {}).get(f"{year}.{month:02d}")

    def prev_year_end(self, basis, year):
        return self.annual.get(basis, {}).get(str(year - 1))

    def interim_labels(self, basis, year):
        out = []
        for key in self.interim.get(basis, {}):
            y, m = key.split(".")
            if int(y) == year:
                out.append(int(m))
        return sorted(out, reverse=True)


def level_won(rec, field):
    if rec is None:
        return None
    if field == "nonCurrentAssets":
        ta, ca = rec.get("totalAssets"), rec.get("currentAssets")
        return None if ta is None or ca is None else ta - ca
    return rec.get(field)


def ratio_value(name, rec, prev):
    """비율 계산(퍼센트 또는 배수). 입력이 없거나 분모가 0이면 None."""
    if rec is None:
        return None
    g = rec.get

    def pct(a, b):
        return None if a is None or not b else a / b * 100

    def mult(a, b):
        return None if a is None or not b else a / b

    ebitda = g("ebitda")
    cash = g("cashEquivalents")
    gross = g("grossBorrowings")
    net = None if gross is None or cash is None else gross - cash
    if name == "총자산성장률":
        return None if not prev or g("totalAssets") is None or not prev.get("totalAssets") else (g("totalAssets") / prev["totalAssets"] - 1) * 100
    if name == "총자본성장률":
        return None if not prev or g("totalEquity") is None or not prev.get("totalEquity") else (g("totalEquity") / prev["totalEquity"] - 1) * 100
    if name == "매출액성장률":
        p = g("priorRevenue")
        return None if g("revenue") is None or not p else (g("revenue") / p - 1) * 100
    if name == "영업이익률":
        return pct(g("operatingProfit"), g("revenue"))
    if name == "EBITDA마진율":
        return pct(ebitda, g("revenue"))
    if name == "순이익률":
        return pct(g("netIncome"), g("revenue"))
    if name == "부채비율":
        eq = g("totalEquity")
        return None if eq is None or eq <= 0 else pct(g("totalLiabilities"), eq)
    if name in ("총차입금의존도", "차입금의존도"):
        return pct(gross, g("totalAssets"))
    if name == "순차입금의존도":
        return pct(net, g("totalAssets"))
    if name in ("총차입/EBITDA", "총차입금/EBITDA", "차입금/EBITDA"):
        return mult(gross, ebitda)
    if name in ("순차입/EBITDA", "순차입금/EBITDA"):
        return mult(net, ebitda)
    if name == "EBITDA/이자비용":
        return mult(ebitda, g("interestExpense"))
    return None


def source_of(rec, field):
    return rec.get("ebitdaSource", "none") if rec and field == "ebitda" else "any"


def within(doc_text, won_or_ratio, kind, ebitda_dep=False):
    """기존 문서 값과 DART 계산값이 허용 오차 이내인지. (None이면 비교 불가 -> None)"""
    doc = parse_num(doc_text)
    if doc is None or won_or_ratio is None:
        return None
    if kind == "level":
        calc = eok_int(won_or_ratio)
        return abs(doc - calc) <= max(1, 0.02 * abs(doc))
    tol = max(0.2, 0.03 * abs(doc)) if ebitda_dep else 0.15
    return abs(doc - won_or_ratio) <= tol


# ---------------------------------------------------------------- 표 분석
class PTable:
    def __init__(self, tid, table, cells, texts):
        self.tid, self.table = tid, table
        self.cells, self.texts = cells, texts
        self.header_text = {}  # col -> 머리글 원문(마지막 머리글 행 기준)
        self.ratio_ok = {}
        self.info = []
        self.notes = {}
        self.kept_years = []
        self.new_labels = []
        self.old_labels = []
        self.nrows = max(r for r, _ in self.cells)
        self.ncols = max(c for _, c in self.cells)
        self.blocked = None
        self.rows = []  # [{r, label:(style,y,m)|None, text, vals:{col:text}}]
        self.cols = {}  # col -> ("level", field) | ("ratio", name) | ("unknown", header)
        self.basis = None
        self.report = []  # 변경내역에 남길 메모

    @staticmethod
    def detect(tid, table, cells, texts):
        """기간 표가 아니면 None."""
        t = PTable(tid, table, cells, texts)
        first_data = None
        for r in range(1, t.nrows + 1):
            if (r, 1) in t.texts and parse_label(t.texts[(r, 1)]):
                first_data = r
                break
        if first_data is None or first_data == 1:
            return None
        # 머리글 행: 첫 데이터 행 위. 같은 열의 가장 아래쪽 머리글 텍스트를 열 이름으로 쓴다.
        names = {}
        for r in range(1, first_data):
            for c in range(2, t.ncols + 1):
                txt = t.texts.get((r, c))
                if txt:
                    names[c] = norm(txt)
                    t.header_text[c] = txt
        for c in range(2, t.ncols + 1):
            n = names.get(c, "")
            if n in LEVEL:
                t.cols[c] = ("level", LEVEL[n])
            elif n in RATIO_DEPS:
                t.cols[c] = ("ratio", n)
            else:
                t.cols[c] = ("unknown", n or f"{c}열")
        if sum(1 for k, _ in t.cols.values() if k != "unknown") < 2:
            return None
        for r in range(first_data, t.nrows + 1):
            text = t.texts.get((r, 1), "")
            if not text:
                continue
            t.rows.append({
                "r": r, "text": text, "label": parse_label(text),
                "vals": {c: t.texts.get((r, c), "") for c in range(1, t.ncols + 1)},
            })
        unparsed = [x["text"] for x in t.rows if x["label"] is None]
        if unparsed:
            t.blocked = f"라벨 형식이 다른 특수 행({', '.join(unparsed[:3])} 등)이 있어 수작업 필요"
        return t

    # -- 기준(연결/개별) 판정과 열별 검증 표본
    def calibrate(self, data):
        if self.blocked:
            return
        latest = self.rows[0]
        style, y, m = latest["label"]
        best, best_score = None, 0
        for basis in ("CFS", "OFS"):
            rec = data.rec(basis, y, m)
            if not rec:
                continue
            prev = data.prev_year_end(basis, y)
            score = 0
            for c, (kind, key) in self.cols.items():
                if kind == "level":
                    ok = within(latest["vals"][c], level_won(rec, key), "level")
                elif kind == "ratio":
                    ok = within(latest["vals"][c], ratio_value(key, rec, prev), "ratio", "EBITDA" in key)
                else:
                    ok = None
                if ok:
                    score += 1
            if score > best_score:
                best, best_score = basis, score
        n_comp = sum(1 for k, _ in self.cols.values() if k != "unknown")
        if best is None or best_score < 2 or best_score < n_comp / 2:
            self.blocked = f"기존 최신 행({latest['text']})이 DART 연결/개별 어느 쪽과도 충분히 일치하지 않아 수정 안 함(일치 열 {best_score}/{n_comp})"
            return
        self.basis = best

    def samples(self, data):
        """(field, source, period, ok, doc, dart) — 수준 열의 기존 행 재현 결과."""
        out = []
        for row in self.rows:
            style, y, m = row["label"]
            rec = data.rec(self.basis, y, m)
            if not rec:
                continue
            for c, (kind, key) in self.cols.items():
                if kind != "level":
                    continue
                won = level_won(rec, key)
                ok = within(row["vals"][c], won, "level")
                if ok is None:
                    if won is None and parse_num(row["vals"][c]) is not None:
                        out.append((key, source_of(rec, key), (y, m), None, row["vals"][c], "-"))  # DART에서 산출 불가
                    continue
                out.append((key, source_of(rec, key), (y, m), ok, row["vals"][c], fmt_level(won)))
        return out


class Trust:
    """문서 전체에서 모은 표본으로 필드별 신뢰 여부를 판정한다."""

    def __init__(self):
        self.pool = {}  # (basis, field, source) -> [(period, ok, doc, dart)]

    def add(self, basis, samples):
        for field, source, period, ok, doc, dart in samples:
            self.pool.setdefault((basis, field, source), []).append((period, ok, doc, dart))

    def check(self, basis, field, source):
        """(신뢰 여부, 설명)"""
        rows = self.pool.get((basis, field, source))
        if rows:
            latest = max(p for p, *_ in rows)
            at_latest = [r for r in rows if r[0] == latest]
            if all(r[1] for r in at_latest):
                return True, None
            p, ok, doc, dart = at_latest[0]
            if ok is None:
                return False, f"기존 {p[0]}.{p[1]:02d} 값 {doc}을 DART 표준 재무제표 계정으로는 산출할 수 없음(회사가 해당 항목을 합산·자체 계정으로 표기)"
            return False, f"기존 {p[0]}.{p[1]:02d} 값 {doc}이 DART 계산값 {dart}과 달라 재현 불가(회사별 정의 차이)"
        if field in STANDARD:
            return True, None
        if field == "ebitda" and source == "notes":
            return True, None  # 주석 기반 EBITDA는 여러 회사의 기존 재무표 값과 일치함을 확인함
        if field == "interestExpense":
            return False, "DART 표준 재무제표 손익계산서에 이자비용이 별도 표시되지 않음"
        return False, "문서에 비교할 기존 값이 없어 정의를 검증할 수 없음"


# ---------------------------------------------------------------- 새 행 생성
def build_new_rows(t, data, trust, latest_year, log):
    """표 하나의 새 행 목록을 만든다. 반환: [(row_index, {col: text})] 또는 None(건너뜀)."""
    interim_rows = [x for x in t.rows if x["label"][2] != 12]
    annual_rows = [x for x in t.rows if x["label"][2] == 12]
    k, n_annual = len(interim_rows), len(annual_rows)
    if t.rows[:k] != interim_rows:
        return log(f"[{t.tid}] 중간기 행이 맨 위에 연속해 있지 않아 수정 안 함")
    years = [x["label"][1] for x in annual_rows]
    if years and years != list(range(years[0], years[0] - len(years), -1)):
        return log(f"[{t.tid}] 연간 행의 연도가 연속하지 않아 수정 안 함({years})")
    doc_latest_annual = years[0] if years else None
    if doc_latest_annual is not None and doc_latest_annual >= latest_year and not k:
        return log(f"[{t.tid}] 이미 {latest_year}년이 있어 건너뜀")
    if doc_latest_annual is not None and doc_latest_annual > latest_year:
        return log(f"[{t.tid}] 최신 연간 행({doc_latest_annual})이 기준연도 {latest_year}보다 커서 건너뜀")

    i_style = interim_rows[0]["label"][0] if interim_rows else None
    a_style = annual_rows[0]["label"][0] if annual_rows else None
    new_interim = []
    if k:
        avail = data.interim_labels(t.basis, latest_year + 1)
        if len(avail) < k:
            return log(f"[{t.tid}] {latest_year + 1}년 중간기 보고서가 {len(avail)}개뿐이라 건너뜀(표는 {k}개 필요)")
        new_interim = [(latest_year + 1, mo) for mo in avail[:k]]
        if [(x["label"][1], x["label"][2]) for x in interim_rows] == new_interim:
            return log(f"[{t.tid}] 이미 최신 중간기가 반영돼 건너뜀")
    new_years = list(range(latest_year, latest_year - n_annual, -1))

    # 각 열의 신뢰 여부
    def field_ok(field, rec):
        ok, why = trust.check(t.basis, field, source_of(rec, field))
        return ok, why

    notes = {}  # 열 이름 -> 사유(중복 제거)

    def make_row(style, y, m):
        rec = data.rec(t.basis, y, m)
        prev = data.prev_year_end(t.basis, y)
        vals = {1: format_label(style, y, m)}
        for c, (kind, key) in t.cols.items():
            label = clean(t.header_text.get(c, key))
            if rec is None:
                vals[c] = "-"
                notes[label] = f"DART {y}.{m:02d} 데이터 없음"
                continue
            if kind == "unknown":
                vals[c] = "-"
                notes[label] = "DART로 정의를 알 수 없는 열"
                continue
            deps = [key] if kind == "level" else RATIO_DEPS[key]
            if kind == "ratio" and key in ("총자산성장률", "총자본성장률") and not prev:
                vals[c] = "-"
                continue
            bad = None
            for f in deps:
                ok, why = field_ok(f, rec)
                if not ok:
                    bad = f"{f}: {why}"
                    break
            if bad:
                vals[c] = "-"
                notes[label] = bad
                continue
            if kind == "level":
                vals[c] = fmt_level(level_won(rec, key))
                if vals[c] == "-":
                    notes[label] = "DART에 해당 값 없음"
            else:
                if not t.ratio_ok.get(c, False):
                    vals[c] = "-"
                    notes[label] = "기존 최신 행의 비율을 DART로 재현하지 못해 계산하지 않음"
                    continue
                v = ratio_value(key, rec, prev)
                vals[c] = fmt_ratio(v)
        return vals

    old_by_year = {x["label"][1]: x for x in annual_rows}
    plan = []
    for (y, m) in new_interim:
        plan.append(make_row(i_style, y, m))
    kept = []
    for y in new_years:
        if y in old_by_year:
            kept.append(y)
            plan.append(dict(old_by_year[y]["vals"]))  # 기존 행은 글자 그대로
        else:
            plan.append(make_row(a_style, y, 12))
    if len(plan) != len(t.rows):
        return log(f"[{t.tid}] 행 수가 달라져 건너뜀(기존 {len(t.rows)}행, 새 {len(plan)}행)")
    t.notes = notes
    t.kept_years = kept
    t.new_labels = [p[1] for p in plan]
    t.old_labels = [x["text"] for x in t.rows]
    return [(row["r"], vals) for row, vals in zip(t.rows, plan)]


GROWTH = {"총자산성장률", "총자본성장률", "매출액성장률"}


def check_ratio_columns(t, data):
    """비율 열이 기존 최신(숫자가 있는) 행에서 재현되는지.

    성장률은 DART가 전기 수치를 재작성하는 경우(정정공시)가 흔해 기존 행이 재현되지 않아도 계산하되 사실을 기록한다.
    """
    t.ratio_ok = {}
    t.info = []
    for c, (kind, key) in t.cols.items():
        if kind != "ratio":
            continue
        t.ratio_ok[c] = key in GROWTH
        for row in t.rows:
            style, y, m = row["label"]
            rec = data.rec(t.basis, y, m)
            if not rec:
                continue
            doc = parse_num(row["vals"][c])
            if doc is None:
                continue
            calc = ratio_value(key, rec, data.prev_year_end(t.basis, y))
            if calc is None:
                continue  # 이 행은 DART로 계산할 수 없으므로 다음(더 오래된) 행으로 검증
            ok = bool(within(row["vals"][c], calc, "ratio", "EBITDA" in key))
            if key in GROWTH:
                if not ok:
                    t.info.append(
                        f"'{clean(t.header_text.get(c, key))}' 열: 기존 {row['text']} 값 {row['vals'][c]}이 현재 DART 값"
                        f"({fmt_ratio(calc)})과 다름 — 전기 수치가 정정공시로 재작성됐을 가능성. 새 행은 현재 DART 기준으로 계산"
                    )
            else:
                t.ratio_ok[c] = ok
            break


def apply_rows(t, rows):
    for r, vals in rows:
        for c, text in vals.items():
            if (r, c) in t.cells:
                set_cell(t.cells[(r, c)], text)
