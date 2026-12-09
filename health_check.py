# 시황 시스템 고장 알림 (평일 17:05, 22:15 서버 cron)
# 문제가 있을 때만 텔레그램으로 알림. 정상이면 로그에 한 줄만 남김.
#   python3 health_check.py evening   # 17:05: 장 마감 뒤 수집(순위·지수·테마·채점·종목 뉴스)과 탐구 노트
#   python3 health_check.py night     # 22:15: 뉴스 수집, Claude 뉴스 선별, 텔레그램 발송
#   python3 health_check.py test      # 알림이 오는지 시험 (검사 결과와 상관없이 한 통 보냄)
import json, shutil, sys, traceback, urllib.parse, urllib.request
from datetime import datetime, timedelta, timezone
from kiwoom import load_env, call
import sb

KST = timezone(timedelta(hours=9))
now = datetime.now(KST)
today = now.date().isoformat()
mode = sys.argv[1] if len(sys.argv) > 1 else "evening"

env = load_env()
TOKEN, CHAT = env.get("TELEGRAM_BOT_TOKEN"), env.get("TELEGRAM_CHAT_ID")


def send(text):
    data = urllib.parse.urlencode({"chat_id": CHAT, "text": text}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{TOKEN}/sendMessage", data=data)
    with urllib.request.urlopen(req, timeout=20) as r:
        json.loads(r.read().decode())


def since(hours):
    t = (datetime.now(timezone.utc) - timedelta(hours=hours)).strftime("%Y-%m-%dT%H:%M:%SZ")
    return t


def count(table, query):
    return len(sb.get(table, query) or [])


def is_holiday():
    # 오늘 순위가 없을 때: 키움 거래대금 순위가 직전 거래일과 같으면 휴장일 (collect_rankings 와 같은 기준)
    prev = sb.get("rankings", "select=trade_date,stock_code,trade_value_mil&list_type=eq.거래대금"
                  f"&exchange=eq.KRX&trade_date=lt.{today}&order=trade_date.desc,rank.asc&limit=10") or []
    d, _ = call("ka10032", "/api/dostk/rkinfo", {"mrkt_tp": "000", "mang_stk_incls": "1", "stex_tp": "1"})
    items = d.get("trde_prica_upper") or []
    if not prev or len(items) < 10:
        return None  # 판단 불가
    for p, r in zip(prev, items[:10]):
        v = float((r.get("trde_prica") or "0").replace("+", "").replace(",", "") or 0)
        if p["stock_code"] != (r.get("stk_cd") or "").strip():
            return False
        if not p["trade_value_mil"] or abs(v - p["trade_value_mil"]) > p["trade_value_mil"] * 0.03:
            return False
    return True


def check():
    problems = []
    trading = count("rankings", f"select=id&trade_date=eq.{today}&limit=1") > 0

    if mode == "evening":
        if not trading:
            h = is_holiday()
            if h is True:
                return [], "휴장일"
            problems.append("순위 저장 안 됨 (16:10 collect_rankings). 지수·테마·노트도 따라서 빠짐"
                            + ("" if h is False else " · 휴장 여부도 판단 못 함(키움 응답 이상)"))
            return problems, "거래일(추정)"
        if count("market_index", f"select=index_name&trade_date=eq.{today}") < 2:
            problems.append("지수 저장 안 됨 (16:11 market_index)")
        if count("themes_daily", f"select=rank&trade_date=eq.{today}&limit=1") == 0:
            problems.append("키움 테마 저장 안 됨 (16:13 themes)")
        if count("news", f"select=id&collected_at=gte.{since(1)}&limit=1") == 0:
            problems.append("최근 1시간 새 뉴스 없음 (뉴스 수집 또는 16:15 stock_news)")
        if count("notes", f"select=note_date&note_date=eq.{today}") == 0:
            problems.append("오늘 탐구 노트 없음 (Claude 예약 작업 16:37). claude.ai 사용량 한도나 작업 실패 확인")
        elif count("predictions", f"select=id&note_date=eq.{today}&predictor=eq.Claude") == 0:
            problems.append("노트는 있는데 Claude 예측 0건")
        return problems, "거래일"

    # night
    if count("news", f"select=id&collected_at=gte.{since(1.5)}&limit=1") == 0:
        problems.append("최근 1시간 30분 새 뉴스 없음 (news_collect cron)")
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    reviews = count("news_reviews", f"select=id&created_at=gte.{midnight}")
    if reviews < 6:
        problems.append(f"오늘 Claude 뉴스 선별 {reviews}회 (보통 8회). 예약 작업 실패나 사용량 한도 확인")
    stuck = count("news_picks", f"select=id&sent_at=is.null&hidden=not.is.true&created_at=lt.{since(0.75)}")
    if stuck:
        problems.append(f"텔레그램 안 보낸 선별 뉴스 {stuck}건 (telegram_send)")
    return problems, "거래일" if trading else "휴장 또는 순위 없음"


def disk():
    u = shutil.disk_usage("/")
    pct = round(100 * u.used / u.total)
    return [f"서버 디스크 {pct}% 사용"] if pct >= 90 else []


if __name__ == "__main__":
    if not TOKEN or not CHAT:
        raise SystemExit(".env에 TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID가 없습니다")
    if mode == "test":
        send("🩺 시황 시스템 고장 알림 시험입니다. 이 메시지가 오면 알림은 정상입니다.")
        print("시험 알림 보냄")
        raise SystemExit
    try:
        problems, day = check()
        problems += disk()
    except Exception as e:
        traceback.print_exc()
        problems, day = [f"점검 자체가 실패: {type(e).__name__}: {str(e)[:150]} (Supabase·키움 연결 확인)"], "?"
    label = "17:05 장 마감 점검" if mode == "evening" else "22:15 뉴스 점검"
    if problems:
        send(f"⚠️ 시황 시스템 이상 · {today} {label}\n\n" + "\n".join("• " + p for p in problems)
             + "\n\n서버 로그: ~/market/logs/")
        print(now.strftime("%m-%d %H:%M"), mode, day, "알림 보냄:", problems)
    else:
        print(now.strftime("%m-%d %H:%M"), mode, day, "정상")
