"""
뉴스 수집 시험 (구글 뉴스 RSS -> Supabase)

확인할 것
1. 구글 뉴스 RSS에서 기사를 받아 올 수 있는가
2. 기사 첫 문단(리드)을 얻을 수 있는가
3. Supabase의 news / keywords / news_keywords 표에 잘 들어가는가

비밀값(GitHub Secrets)
- SUPABASE_URL
- SUPABASE_SECRET_KEY
"""

import json
import os
import sys
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
from urllib.parse import quote

import requests
from bs4 import BeautifulSoup

SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
SECRET_KEY = os.environ["SUPABASE_SECRET_KEY"]
REST = f"{SUPABASE_URL}/rest/v1"
SB_HEADERS = {"apikey": SECRET_KEY, "Content-Type": "application/json"}

# 시험용 수집 키워드 (정식 운영 때는 Supabase keywords 표에서 읽어 옴)
TEST_QUERIES = ["삼성 주가", "SK하이닉스 특징주", "AI 관련주", "공급계약 체결"]

# 키워드마다 첫 문단을 시도해 볼 기사 수 (시험이라 적게)
LEAD_TRY_PER_QUERY = 3

WEB_HEADERS = {"User-Agent": "Mozilla/5.0 (market-site news test)"}


def rss_url(query: str) -> str:
    q = quote(f"{query} when:1d")
    return f"https://news.google.com/rss/search?q={q}&hl=ko&gl=KR&ceid=KR:ko"


def fetch_rss(query: str):
    r = requests.get(rss_url(query), headers=WEB_HEADERS, timeout=20)
    r.raise_for_status()
    root = ET.fromstring(r.content)
    items = []
    for it in root.iter("item"):
        title = (it.findtext("title") or "").strip()
        link = (it.findtext("link") or "").strip()
        pub = it.findtext("pubDate")
        src = it.find("source")
        publisher = src.text.strip() if src is not None and src.text else None
        # 구글 뉴스 제목 끝의 " - 언론사" 제거
        if publisher and title.endswith(f" - {publisher}"):
            title = title[: -len(f" - {publisher}")].strip()
        published_at = None
        if pub:
            try:
                published_at = parsedate_to_datetime(pub).isoformat()
            except Exception:
                pass
        if title and link:
            items.append(
                {"title": title, "url": link, "publisher": publisher, "published_at": published_at}
            )
    return items


def try_lead(link: str):
    """기사 페이지를 열어 첫 문단을 시도. (최종 주소, 첫 문단, 결과 설명)"""
    try:
        r = requests.get(link, headers=WEB_HEADERS, timeout=10, allow_redirects=True)
        final_url = r.url
        if "news.google.com" in final_url:
            return final_url, None, "구글 주소에서 기사로 넘어가지 못함"
        soup = BeautifulSoup(r.text, "html.parser")
        meta = soup.find("meta", property="og:description") or soup.find(
            "meta", attrs={"name": "description"}
        )
        if meta and meta.get("content", "").strip():
            return final_url, meta["content"].strip()[:500], "기사 요약(메타)에서 얻음"
        for p in soup.find_all("p"):
            text = p.get_text(" ", strip=True)
            if len(text) >= 40:
                return final_url, text[:500], "본문 첫 문단에서 얻음"
        return final_url, None, "문단을 찾지 못함"
    except Exception as e:
        return link, None, f"오류: {type(e).__name__}"


def sb_upsert(table: str, rows, on_conflict: str, resolution: str):
    r = requests.post(
        f"{REST}/{table}?on_conflict={on_conflict}",
        headers={**SB_HEADERS, "Prefer": f"resolution={resolution},return=representation"},
        data=json.dumps(rows),
        timeout=20,
    )
    if r.status_code >= 300:
        print(f"[Supabase 오류] {table}: {r.status_code} {r.text[:300]}")
        sys.exit(1)
    return r.json() if r.text else []


def main():
    # 1) 키워드 등록
    kw_rows = [{"keyword": q, "origin": "직접 추가", "memo": "수집 시험"} for q in TEST_QUERIES]
    keywords = sb_upsert("keywords", kw_rows, "keyword", "merge-duplicates")
    kw_id = {k["keyword"]: k["id"] for k in keywords}
    print(f"키워드 {len(kw_id)}개 준비 완료\n")

    summary = []
    for query in TEST_QUERIES:
        try:
            items = fetch_rss(query)
        except Exception as e:
            print(f"[{query}] RSS 받기 실패: {type(e).__name__} {e}")
            summary.append((query, 0, 0, 0))
            continue

        lead_ok = 0
        for i, item in enumerate(items):
            item["lead"] = None
            if i < LEAD_TRY_PER_QUERY:
                final_url, lead, note = try_lead(item["url"])
                item["lead"] = lead
                if lead:
                    lead_ok += 1
                print(f"[{query}] 첫 문단 시도 {i + 1}: {note}")
                print(f"    제목: {item['title'][:60]}")
                print(f"    도착 주소: {final_url[:100]}")

        saved = sb_upsert("news", items, "url", "merge-duplicates") if items else []
        links = [{"news_id": n["id"], "keyword_id": kw_id[query]} for n in saved]
        if links:
            sb_upsert("news_keywords", links, "news_id,keyword_id", "ignore-duplicates")

        summary.append((query, len(items), min(len(items), LEAD_TRY_PER_QUERY), lead_ok))
        print()

    print("===== 시험 결과 =====")
    print("키워드 | 받은 기사 수 | 첫 문단 시도 | 첫 문단 성공")
    for q, n, tried, ok in summary:
        print(f"{q} | {n} | {tried} | {ok}")


if __name__ == "__main__":
    main()
