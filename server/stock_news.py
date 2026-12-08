# 순위 종목별 뉴스를 모아 재료 대분류를 추정 (평일 16:15, 순위 저장 뒤)
# - 오늘 거래대금·거래량 50위 + 상승률 20위 (ETF 등 제외, 일반 종목만)
# - 종목마다 구글 뉴스 RSS "종목명 주가" 최근 하루 → 제목에 종목명이 있는 기사만 사용
# - news / news_stocks 에 저장하고, 제목 단어 규칙으로 기준서 재료 대분류를 추정해 stock_materials 에 저장
import re, sys, time, urllib.request, urllib.parse
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from kiwoom import _kst
import sb

TOP = {"거래대금": 50, "거래량": 50, "상승률": 20}
UA = "Mozilla/5.0 (market-server stock news)"

# 앞에 있는 규칙이 먼저 (한 제목에 여러 단어가 있으면 앞쪽 분류)
RULES = [
    ("M&A", r"인수|합병|최대주주|경영권|지분 ?매각|매각 ?추진|공개매수"),
    ("수주", r"수주|공급계약|공급 ?계약|납품 ?계약|계약 ?체결|단일판매"),
    ("실적", r"실적|영업이익|영업익|흑자|어닝|순이익|매출 ?(증가|급증|최대)|잠정 ?실적"),
    ("기술", r"임상|품목허가|허가 ?획득|FDA|특허|신약|기술 ?이전|기술수출|개발 ?성공|세계 ?최초|국내 ?최초|양산"),
    ("자본·수급", r"자사주|무상증자|유상증자|배당|지수 ?편입|MSCI|코스피200|액면분할"),
    ("정책", r"정부|정책|규제|법안|예산|국회|국책|지원책|부양책"),
    ("정치·인물", r"대선|대통령|후보|정치|테마주"),
    ("사건·사고", r"해킹|화재|사고|지진|전쟁|감염|폭발|정전|유출|재난"),
    ("원자재·가격", r"가격 ?인상|가격 ?상승|유가|리튬|구리|니켈|금값|원자재"),
    ("해외연동", r"미국|중국|일본|엔비디아|테슬라|애플|트럼프|해외"),
]


def num(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def fetch(query):
    q = urllib.parse.quote(f"{query} when:1d")
    url = f"https://news.google.com/rss/search?q={q}&hl=ko&gl=KR&ceid=KR:ko"
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=20) as r:
        root = ET.fromstring(r.read())
    items = []
    for it in root.iter("item"):
        title = (it.findtext("title") or "").strip()
        link = (it.findtext("link") or "").strip()
        src = it.find("source")
        pub = src.text.strip() if src is not None and src.text else None
        if pub and title.endswith(f" - {pub}"):
            title = title[: -len(f" - {pub}")].strip()
        at = None
        if it.findtext("pubDate"):
            try:
                at = parsedate_to_datetime(it.findtext("pubDate")).isoformat()
            except Exception:
                pass
        if title and link:
            items.append({"title": title, "url": link, "publisher": pub, "published_at": at})
    return items


def has_name(title, name):
    if re.fullmatch(r"[A-Za-z0-9&.\- ]+", name):
        # 영문 이름은 단어 경계로. 뒤에 한글이 두 글자 이상 붙으면 다른 회사 이름으로 봄 (예: SK하이닉스, DB손해보험)
        return re.search(r"(?<![A-Za-z])" + re.escape(name) + r"(?![A-Za-z]|[가-힣]{2})", title) is not None
    return name in title


def classify(titles, name):
    for t in titles:  # 최신 기사부터
        body = t.replace(name, " ")  # 종목명 속 단어(예: 한국전자인증의 '인증')로 잘못 분류하지 않게
        for mtype, pat in RULES:
            if re.search(pat, body):
                return mtype, t
    return None, (titles[0] if titles else None)


now = _kst()
trade_date = "%s-%s-%s" % (now[:4], now[4:6], now[6:8])
rows = sb.get("rankings", "select=list_type,rank,stock_code,stock_name&trade_date=eq.%s&order=rank.asc&limit=1000" % trade_date) or []
if not rows:
    print(trade_date, "오늘 순위가 없어 건너뜀")
    raise SystemExit
codes = sorted({r["stock_code"] for r in rows})
info = {}
for i in range(0, len(codes), 150):
    for s in sb.get("stocks", "select=stock_code,name,kind&stock_code=in.(%s)" % ",".join(codes[i:i + 150])) or []:
        info[s["stock_code"]] = s

targets, seen = [], set()
for lt, n in TOP.items():
    cnt = 0
    for r in rows:
        if r["list_type"] != lt:
            continue
        s = info.get(r["stock_code"])
        if not s or s["kind"] != "일반":
            continue
        cnt += 1
        if cnt > n:
            break
        if r["stock_code"] not in seen:
            seen.add(r["stock_code"])
            targets.append((r["stock_code"], s["name"]))

saved_news = linked = typed = 0
mats = []
for code, name in targets:
    items = None
    for wait in (0, 10, 30):  # 구글이 너무 잦다고(429) 하면 쉬었다가 다시
        time.sleep(wait)
        try:
            items = [it for it in fetch(f"{name} 주가") if has_name(it["title"], name)]
            break
        except Exception as e:
            err = e
    if items is None:
        print("RSS 실패", code, err)
        continue
    items = list({it["url"]: it for it in items}.values())
    items.sort(key=lambda x: x["published_at"] or "", reverse=True)
    items = items[:10]
    if items:
        got = sb._req("POST", "news?on_conflict=url&select=id,url", items,
                      "resolution=merge-duplicates,return=representation") or []
        saved_news += len(got)
        links = [{"news_id": g["id"], "stock_code": code} for g in got]
        if links:
            sb._req("POST", "news_stocks?on_conflict=news_id,stock_code", links,
                    "resolution=ignore-duplicates,return=minimal")
            linked += len(links)
    mtype, head = classify([it["title"] for it in items], name)
    url = next((it["url"] for it in items if it["title"] == head), None)
    typed += 1 if mtype else 0
    mats.append({"trade_date": trade_date, "stock_code": code, "material_type": mtype,
                 "headline": head, "url": url, "news_count": len(items), "method": "제목 규칙",
                 "updated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    time.sleep(1.5)

# 노트에서 확인한 값(method='Claude 확인')은 덮어쓰지 않음
done = {m["stock_code"] for m in (sb.get("stock_materials", "select=stock_code&trade_date=eq.%s&method=neq.제목 규칙" % trade_date) or [])}
mats = [m for m in mats if m["stock_code"] not in done]
sb.upsert("stock_materials", mats, "trade_date,stock_code")
print(trade_date, "대상 종목:", len(targets), "/ 기사 저장:", saved_news, "/ 연결:", linked,
      "/ 분류됨:", typed, "/ 기사만:", sum(1 for m in mats if not m["material_type"] and m["news_count"]),
      "/ 기사 없음:", sum(1 for m in mats if not m["news_count"]))
