# Claude가 고른 뉴스(news_picks 중 아직 안 보낸 것)를 텔레그램으로 보냄 (서버 cron, 5분마다)
# 필요한 값 (~/market/.env): TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
import html, json, sys, time, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
from kiwoom import load_env
import sb

KST = timezone(timedelta(hours=9))
RAW_LIMIT = 7500        # 구글 뉴스 링크가 길어 한 통의 원본 길이를 제한 (예전 봇과 같은 값)
MAX_ITEMS_PER_MSG = 20
STARS = {3: "★★★", 2: "★★", 1: "★"}

env = load_env()
TOKEN, CHAT = env.get("TELEGRAM_BOT_TOKEN"), env.get("TELEGRAM_CHAT_ID")
if not TOKEN or not CHAT:
    raise SystemExit(".env에 TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID가 없습니다")


def send(text):
    data = urllib.parse.urlencode({"chat_id": CHAT, "text": text, "parse_mode": "HTML",
                                   "disable_web_page_preview": "true"}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{TOKEN}/sendMessage", data=data)
    with urllib.request.urlopen(req, timeout=20) as r:
        j = json.loads(r.read().decode())
    if not j.get("ok"):
        raise RuntimeError(j)


def e(s):
    return html.escape(str(s or ""), quote=False)


if "--test" in sys.argv:
    send("✅ 시황 서버 텔레그램 연결 테스트")
    print("테스트 메시지 보냄")
    raise SystemExit

picks = sb.get("news_picks", "select=id,review_id,material_type,stocks,reason,importance,"
               "news(title,url,publisher,published_at),news_reviews(window_end,reviewed_count,picked_count)"
               "&sent_at=is.null&order=review_id.asc,importance.desc,id.asc&limit=200") or []
if not picks:
    raise SystemExit

batches = {}
for p in picks:
    batches.setdefault(p["review_id"], []).append(p)

sent_ids = []
for rid, items in batches.items():
    rv = items[0].get("news_reviews") or {}
    when = ""
    if rv.get("window_end"):
        when = datetime.fromisoformat(rv["window_end"]).astimezone(KST).strftime("%m/%d %H:%M")
    head = f"📰 <b>Claude 선별 뉴스</b> {when} · {rv.get('reviewed_count', '?')}건 중 {len(items)}건"
    lines, chunk_ids = [], []

    def flush(cont=False):
        if not lines:
            return
        send((head + (" (계속)" if cont else "")) + "\n\n" + "\n\n".join(lines))
        sent_ids.extend(chunk_ids)
        time.sleep(1)

    cont = False
    for p in items:
        n = p.get("news") or {}
        tag = f"[{e(p['material_type'])}] " if p.get("material_type") else ""
        stocks = f"{e(p['stocks'])} | " if p.get("stocks") else ""
        line = (f"{STARS.get(p['importance'], '★★')} {tag}{stocks}"
                f"<a href=\"{html.escape(n.get('url') or '', quote=True)}\">{e(n.get('title'))}</a>"
                f" <i>{e(n.get('publisher'))}</i>")
        if p.get("reason"):
            line += f"\n  └ {e(p['reason'])}"
        if lines and (len(head) + sum(len(x) for x in lines) + len(line) > RAW_LIMIT or len(lines) >= MAX_ITEMS_PER_MSG):
            flush(cont)
            cont, lines, chunk_ids = True, [], []
        lines.append(line)
        chunk_ids.append(p["id"])
    flush(cont)

now = datetime.now(timezone.utc).isoformat()
for i in range(0, len(sent_ids), 100):
    sb._req("PATCH", "news_picks?id=in.(%s)" % ",".join(map(str, sent_ids[i:i + 100])),
            {"sent_at": now}, "return=minimal")
print(datetime.now(KST).strftime("%m/%d %H:%M"), "보냄:", len(sent_ids), "건")
