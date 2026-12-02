"""
뉴스 정식 수집 (구글 뉴스 RSS -> Supabase)

하는 일
1. Supabase keywords 표에서 켜져 있는(active) 키워드를 읽어 와 최근 하루치 뉴스를 받음
   (한 번에 저장하는 기사는 최신 순으로 settings.max_news_per_run 건까지, 기본 500)
2. 제목에 강조 단어(options 표의 '강조 단어')가 있으면 표시
3. news 표에 저장하고, 키워드와 연결 (news_keywords)
4. 같은 소식을 다룬 기사들을 하나로 묶음 (news.group_key)

첫 문단은 받지 않음 (구글 RSS 링크가 기사 주소로 넘어가지 않아서. 시험으로 확인함)

비밀값(GitHub Secrets): SUPABASE_URL, SUPABASE_SECRET_KEY
"""

import json
import math
import os
import re
import sys
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import quote

import requests

SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
SECRET_KEY = os.environ["SUPABASE_SECRET_KEY"]
REST = f"{SUPABASE_URL}/rest/v1"
SB_HEADERS = {"apikey": SECRET_KEY, "Content-Type": "application/json"}
WEB_HEADERS = {"User-Agent": "Mozilla/5.0 (market-site news collector)"}


# ---------------- Supabase ----------------

def sb_get(path: str):
    r = requests.get(f"{REST}/{path}", headers=SB_HEADERS, timeout=30)
    if r.status_code >= 300:
        print(f"[Supabase 읽기 오류] {path}: {r.status_code} {r.text[:300]}")
        sys.exit(1)
    return r.json()


def sb_upsert(table: str, rows, on_conflict: str, resolution: str, returning=True):
    if not rows:
        return []
    prefer = f"resolution={resolution}," + ("return=representation" if returning else "return=minimal")
    r = requests.post(
        f"{REST}/{table}?on_conflict={on_conflict}",
        headers={**SB_HEADERS, "Prefer": prefer},
        data=json.dumps(rows),
        timeout=60,
    )
    if r.status_code >= 300:
        print(f"[Supabase 저장 오류] {table}: {r.status_code} {r.text[:300]}")
        sys.exit(1)
    return r.json() if returning and r.text else []


def sb_patch(path: str, values: dict):
    r = requests.patch(
        f"{REST}/{path}",
        headers={**SB_HEADERS, "Prefer": "return=minimal"},
        data=json.dumps(values),
        timeout=30,
    )
    if r.status_code >= 300:
        print(f"[Supabase 수정 오류] {path}: {r.status_code} {r.text[:300]}")
        sys.exit(1)


def load_settings():
    rows = sb_get("settings?select=key,value")
    return {r["key"]: r["value"] for r in rows}


# ---------------- RSS ----------------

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
        src = it.find("source")
        publisher = src.text.strip() if src is not None and src.text else None
        if publisher and title.endswith(f" - {publisher}"):
            title = title[: -len(f" - {publisher}")].strip()
        published_at = None
        pub = it.findtext("pubDate")
        if pub:
            try:
                published_at = parsedate_to_datetime(pub).isoformat()
            except Exception:
                pass
        if title and link:
            items.append({"title": title, "url": link, "publisher": publisher, "published_at": published_at})
    return items


# ---------------- 같은 소식 묶기 ----------------

def _norm(t: str) -> str:
    t = re.sub(r"\[[^\]]*\]", " ", t)
    t = re.sub(r"[:：]\s*기업주식정보|\(종합\d*보?\)", " ", t)
    return re.sub(r"[^0-9A-Za-z가-힣]", "", t).lower()


def _subject(t: str) -> str:
    """제목 맨 앞의 회사명(주어). 예: 'OCI, SK실트론과...' -> 'oci'"""
    t = re.sub(r"\[[^\]]*\]", " ", t).strip().lstrip("\"'“”‘’ ")
    return re.split(r"[\s,·…\-:\"'“”‘’]", t, maxsplit=1)[0].lower()


def _same_subject(a: str, b: str) -> bool:
    return bool(a) and bool(b) and (a.startswith(b) or b.startswith(a))


def _vectors(rows):
    docs = {}
    for r in rows:
        t = _norm(r["title"])
        docs[r["id"]] = Counter(t[i:i + 2] for i in range(len(t) - 1))
    df = Counter()
    for c in docs.values():
        df.update(set(c))
    n = len(docs)
    vec = {}
    for i, c in docs.items():
        v = {g: tf * (math.log((n + 1) / (df[g] + 1)) + 1) for g, tf in c.items()}
        norm = math.sqrt(sum(x * x for x in v.values())) or 1
        vec[i] = {g: x / norm for g, x in v.items()}
    return vec


def _cos(a, b):
    if len(a) > len(b):
        a, b = b, a
    return sum(x * b.get(g, 0) for g, x in a.items())


def assign_groups(threshold: float, window_hours: int):
    since = (datetime.now(timezone.utc) - timedelta(hours=window_hours)).isoformat()
    rows = sb_get(
        f"news?select=id,title,url,group_key,published_at"
        f"&published_at=gte.{quote(since)}&order=published_at.asc"
    )
    if not rows:
        return 0, []
    vec = _vectors(rows)
    subj = {r["id"]: _subject(r["title"]) for r in rows}

    groups = {}  # group_key -> [ids]
    for r in rows:
        if r["group_key"]:
            groups.setdefault(r["group_key"], []).append(r["id"])

    new_members = {}  # group_key -> 이번에 새로 묶인 기사 번호들
    for r in rows:
        if r["group_key"]:
            continue
        best_key, best_score = None, 0.0
        for key, members in groups.items():
            if not _same_subject(subj[r["id"]], subj[members[0]]):
                continue
            score = max(_cos(vec[r["id"]], vec[m]) for m in members)
            if score > best_score:
                best_key, best_score = key, score
        key = best_key if best_key and best_score >= threshold else str(r["id"])
        groups.setdefault(key, []).append(r["id"])
        new_members.setdefault(key, []).append(r["id"])

    for key, ids in new_members.items():
        sb_patch(f"news?id=in.({','.join(map(str, ids))})", {"group_key": key})
    updated = sum(len(v) for v in new_members.values())
    big = sorted(groups.items(), key=lambda kv: -len(kv[1]))[:5]
    title_of = {r["id"]: r["title"] for r in rows}
    return updated, [(len(m), title_of[m[0]]) for _, m in big if len(m) > 1]


# ---------------- 실행 ----------------

def main():
    settings = load_settings()
    threshold = float(settings.get("cluster_threshold", "0.25"))
    window = int(settings.get("cluster_window_hours", "48"))

    keywords = sb_get("keywords?select=id,keyword&active=is.true&order=id")
    highlight_words = [
        o["value"] for o in sb_get(f"options?select=value&category=eq.{quote('강조 단어')}&active=is.true")
    ]
    print(f"키워드 {len(keywords)}개, 강조 단어 {highlight_words}\n")

    by_url = {}           # 같은 기사가 여러 키워드에 걸리면 한 번만 저장
    url_keywords = {}     # url -> {keyword_id}
    per_kw = []
    for kw in keywords:
        try:
            items = fetch_rss(kw["keyword"])
        except Exception as e:
            print(f"[{kw['keyword']}] RSS 받기 실패: {type(e).__name__}")
            per_kw.append((kw["keyword"], 0))
            continue
        for it in items:
            it["highlights"] = [w for w in highlight_words if w in it["title"]]
            by_url.setdefault(it["url"], it)
            url_keywords.setdefault(it["url"], set()).add(kw["id"])
        per_kw.append((kw["keyword"], len(items)))

    # 최신 순으로 정렬해 한 번에 저장할 기사 수 제한 (settings.max_news_per_run)
    max_news = int(settings.get("max_news_per_run", "500"))
    collected = len(by_url)
    newest = sorted(by_url.values(), key=lambda it: it["published_at"] or "", reverse=True)[:max_news]
    by_url = {it["url"]: it for it in newest}
    if collected > max_news:
        print(f"받은 기사 {collected}건 중 최신 {max_news}건만 저장합니다\n")

    saved = sb_upsert("news", list(by_url.values()), "url", "merge-duplicates")
    id_of = {n["url"]: n["id"] for n in saved}
    links = [{"news_id": id_of[u], "keyword_id": k} for u, ks in url_keywords.items() if u in id_of for k in ks]
    sb_upsert("news_keywords", links, "news_id,keyword_id", "ignore-duplicates", returning=False)

    grouped, top = assign_groups(threshold, window)
    highlighted = [it for it in by_url.values() if it["highlights"]]

    print("===== 수집 결과 =====")
    for k, n in per_kw:
        print(f"{k}: {n}건")
    print(f"\n저장한 기사(중복 제외): {len(by_url)}건 / 새로 묶음 처리: {grouped}건")
    print(f"강조 단어가 들어간 기사: {len(highlighted)}건")
    for it in highlighted[:10]:
        print(f"  [{','.join(it['highlights'])}] {it['title'][:60]}")
    print("\n기사가 많이 몰린 소식 (최근):")
    for n, t in top:
        print(f"  {n}건 | {t[:60]}")


if __name__ == "__main__":
    main()
