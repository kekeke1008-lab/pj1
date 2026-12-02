"""갱신본 문서 본문(표 밖)의 기간 표기 문단을 분류해 변경내역 파일 끝에 '본문 점검 목록'으로 덧붙인다.

본문은 수정하지 않는다. 같은 '2025.09'라도 DART 재무 서술, 사건 날짜, 기준일 라벨, 다른 출처 자료(PF 우발채무·수주잔고·
여신현황 등)가 섞여 있어 일괄 치환하면 사실이 틀어지기 때문에, 사람이 고칠 곳을 고르도록 분류만 한다.

  python body_review.py <갱신본.docx>      # <갱신본>_변경내역.txt 끝에 덧붙임(이미 있으면 교체)
"""
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
MARK = "[본문 점검 목록]"

PERIOD = re.compile(
    r"(20\d{2}\.\s?\d{1,2}(\.\d{1,2})?|20\d{2}\.\dQ|20\d{2}년|[’']\d{2}\.\d{1,2}|[’']\d{2}년|\d{1,2}월말|\d분기|상반기|하반기|\dQ\d{2}|\d{2}\.\d{2}\s*기준)"
)
LABEL = re.compile(r"\(?\s*기준\s*[:：]|\(\s*\d{4}\s*년\s*\d{1,2}\s*월[말\s]*기준\s*\)|기준\)")
EVENT = re.compile(r"(\d{4}\s*년\s*\d{1,2}\s*월\s*\d{1,2}\s*일|[’']\d{2}\.\d{2}\.\d{2}|\d{4}\.\d{2}\.\d{2}\s*(?!기준))")
FIN = re.compile(r"(영업이익|영업손실|영업적자|매출|순이익|EBITDA|차입금|현금성자산|부채비율|자기자본|총자산|자본총계|이익률|연환산)")
OTHER_SRC = re.compile(r"(PF|우발채무|수주|미청구|분양|여신|지분|주주|시공능력|계약잔|사업장|한도|승인|위원회|MOU|매각)")


def classify(text):
    if LABEL.search(text) and len(text) < 160:
        return "기준일 라벨"
    if EVENT.search(text):
        return "사건·일정 날짜"
    if FIN.search(text) and not OTHER_SRC.search(text):
        return "재무 서술(DART 관련 가능)"
    if OTHER_SRC.search(text):
        return "다른 출처 자료(DART 아님)"
    return "기타"


def body_paragraphs(path):
    root = ET.fromstring(zipfile.ZipFile(path).read("word/document.xml"))
    in_table = set()
    for tbl in root.iter(W + "tbl"):
        for p in tbl.iter(W + "p"):
            in_table.add(id(p))
    for p in root.iter(W + "p"):
        if id(p) in in_table:
            continue
        text = re.sub(r"\s+", " ", "".join(x.text or "" for x in p.iter(W + "t"))).strip()
        if text and PERIOD.search(text):
            yield text


def main():
    docx = sys.argv[1]
    log_path = os.path.splitext(docx)[0] + "_변경내역.txt"
    groups = {}
    for text in body_paragraphs(docx):
        groups.setdefault(classify(text), []).append(text)

    order = ["재무 서술(DART 관련 가능)", "기준일 라벨", "다른 출처 자료(DART 아님)", "사건·일정 날짜", "기타"]
    lines = [
        "",
        MARK,
        "본문(표 밖)은 수정하지 않았습니다. 기간 표기가 있는 문단을 분류만 했으니 Word 찾기(Ctrl+F)로 앞부분을 검색해 필요한 곳만 고치세요.",
        "- 사건·일정 날짜(회의·매각·판결 등)는 갱신 대상이 아닙니다. 기준일 라벨과 다른 출처 자료는 표 속 자료를 갱신한 뒤에 바꾸세요.",
        f"- 합계 {sum(len(v) for v in groups.values())}개 문단",
        "",
    ]
    for key in order:
        items = groups.get(key, [])
        if not items:
            continue
        lines.append(f"## {key} ({len(items)}개)")
        for t in items:
            lines.append("  · " + (t if len(t) <= 110 else t[:110] + "…"))
        lines.append("")

    old = open(log_path, encoding="utf-8").read() if os.path.exists(log_path) else ""
    if MARK in old:
        old = old[: old.index(MARK)].rstrip("\n") + "\n"
    open(log_path, "w", encoding="utf-8").write(old + "\n".join(lines) + "\n")
    print(os.path.basename(log_path), {k: len(v) for k, v in groups.items()})


if __name__ == "__main__":
    main()
