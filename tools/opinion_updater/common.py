"""의견서 갱신 도구 공용 유틸(값 포맷, Word 표 읽기/쓰기)."""
import math
import re

WD_CHARACTER = 1


# ----------------------------------------------------------------- 값 포맷/비교
def eok_int(won):
    """원 -> 억원 정수(반올림)."""
    if won is None:
        return None
    v = abs(won) / 1e8
    n = int(math.floor(v + 0.5))
    return -n if won < 0 else n


def fmt_eok(won):
    n = eok_int(won)
    return "-" if n is None else f"{n:,}"


def fmt_ratio(v):
    return "-" if v is None else f"{round(v + 1e-9, 1):.1f}"


def parse_num(text):
    t = text.replace(",", "").replace("%", "").replace("배", "").strip()
    if t in ("", "-"):
        return None
    try:
        return float(t)
    except ValueError:
        return None


def clean(text):
    return re.sub(r"[\r\x07\x0b]+", " ", text).strip()


# ----------------------------------------------------------------- Word 표 유틸
def collect_tables(doc):
    flat = []

    def walk(tables, prefix):
        for i in range(1, tables.Count + 1):
            t = tables(i)
            tid = f"{prefix}{i}"
            flat.append((tid, t))
            try:
                n = t.Range.Cells.Count
            except Exception:
                n = 0
            seen = set()
            for ci in range(1, n + 1):
                try:
                    cell = t.Range.Cells(ci)
                    if cell.Tables.Count and (cell.RowIndex, cell.ColumnIndex) not in seen:
                        seen.add((cell.RowIndex, cell.ColumnIndex))
                        walk(cell.Tables, f"{tid}.r{cell.RowIndex}c{cell.ColumnIndex}.")
                except Exception:
                    continue

    walk(doc.Tables, "")
    return flat


def read_grid(table):
    """{(row, col): cell} 와 {(row, col): text}. 병합 셀이 있어도 실제 셀 기준으로 읽는다."""
    cells, texts = {}, {}
    for ci in range(1, table.Range.Cells.Count + 1):
        c = table.Range.Cells(ci)
        key = (c.RowIndex, c.ColumnIndex)
        cells[key] = c
        texts[key] = clean(c.Range.Text)
    return cells, texts


def set_cell(cell, text):
    """셀 서식(글꼴·정렬)을 유지한 채 텍스트만 교체한다."""
    rng = cell.Range
    rng.MoveEnd(WD_CHARACTER, -1)  # 셀 끝 표시 문자 제외
    if clean(rng.Text) == text:
        return False
    rng.Text = text
    return True
