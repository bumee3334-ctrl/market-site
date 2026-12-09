# 신규 진입 종목 기간 추적 (평일 16:30, 순위·종목 뉴스 저장 뒤)
# 1) 오늘 신규 진입(거래대금·거래량 50위 새로 등장) + 상한가 종목을 period_tracking 에 등록 (DB 함수 track_entries)
# 2) 등록된 지 20거래일 안 된 종목과, 60거래일이 됐는데 r60 이 빈 종목만 키움 일봉(ka10081)으로
#    진입일 종가 대비 1·5·20·60거래일 뒤 수익률과 20일 안 최대 상승·하락을 채움
#    (차트 TR은 초당 3회 제한이라 0.4초 간격)
#   python3 track.py           # 보통 실행
#   python3 track.py --date 2026-12-08   # 그 날짜 신규 진입 다시 등록 (지난 날 채우기)
import json, sys, time, urllib.request
from datetime import datetime, timedelta, timezone
from kiwoom import call
import sb

KST = timezone(timedelta(hours=9))
today = datetime.now(KST).date().isoformat()
if "--date" in sys.argv:
    today = sys.argv[sys.argv.index("--date") + 1]

dates = [d["trade_date"] for d in (sb.get("rankings", "select=trade_date&list_type=eq.거래대금&rank=eq.1&order=trade_date.asc") or [])]
dates = sorted(set(dates))
if today in dates:
    # sb._req 는 주소의 '/'를 바꿔 보내서 rpc 호출이 안 되므로 직접 호출
    req = urllib.request.Request(sb.URL + "rpc/track_entries", data=json.dumps({"p_date": today}).encode(),
                                 headers={"apikey": sb.KEY, "Content-Type": "application/json", "User-Agent": sb.UA},
                                 method="POST")
    with urllib.request.urlopen(req, timeout=60) as r:
        n = json.loads(r.read().decode() or "null")
    print(today, "신규 진입 등록:", n)
elif "--date" in sys.argv:
    raise SystemExit(f"{today} 순위 데이터가 없습니다")
else:
    print(today, "오늘 순위 없음(휴장?) - 등록은 건너뛰고 수익률만 갱신")

pos = {d: i for i, d in enumerate(dates)}
last = len(dates) - 1


def num(s):
    s = (s or "").replace("+", "").replace("-", "").replace(",", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def pct(a, b):
    return round((a / b - 1) * 100, 2) if a and b else None


rows = sb.get("period_tracking", "select=entry_date,stock_code,stock_name,entry_price,r60,days_seen&done=is.false"
              "&order=entry_date.asc&limit=5000") or []
todo = []
for r in rows:
    if r["entry_date"] not in pos:
        continue
    elapsed = last - pos[r["entry_date"]]
    if elapsed == 0 and r["entry_price"]:
        continue
    if elapsed <= 20 or (elapsed >= 60 and r["r60"] is None) or not r["entry_price"]:
        todo.append((r, elapsed))

base_dt = dates[-1].replace("-", "") if dates else today.replace("-", "")
charts = {}
ok = fail = 0
for r, elapsed in todo:
    code = r["stock_code"]
    if code not in charts:
        d, _ = call("ka10081", "/api/dostk/chart", {"stk_cd": code, "base_dt": base_dt, "upd_stkpc_tp": "1"})
        time.sleep(0.4)
        if d.get("return_code") != 0:
            print(r["stock_name"], "일봉 실패:", d.get("return_msg"))
            charts[code] = None
        else:
            bars = {}
            for b in d.get("stk_dt_pole_chart_qry") or []:
                dt = b.get("dt", "")
                bars[f"{dt[:4]}-{dt[4:6]}-{dt[6:8]}"] = (num(b.get("cur_prc")), num(b.get("high_pric")), num(b.get("low_pric")))
            charts[code] = bars
    bars = charts[code]
    if not bars or r["entry_date"] not in bars:
        fail += 1
        continue
    entry = bars[r["entry_date"]][0]
    i0 = pos[r["entry_date"]]
    after = [bars[dates[j]] for j in range(i0 + 1, len(dates)) if dates[j] in bars]
    upd = {"entry_price": entry, "days_seen": len(after), "updated_at": datetime.now(timezone.utc).isoformat()}
    for k in (1, 5, 20, 60):
        if len(after) >= k:
            upd[f"r{k}"] = pct(after[k - 1][0], entry)
    w = after[:20]
    if w:
        upd["max_up20"] = pct(max(x[1] for x in w if x[1]), entry)
        upd["max_dn20"] = pct(min(x[2] for x in w if x[2]), entry)
    if len(after) >= 60:
        upd["done"] = True
    sb._req("PATCH", f"period_tracking?entry_date=eq.{r['entry_date']}&stock_code=eq.{code}", upd)
    ok += 1

print(today, "수익률 갱신:", ok, "건 / 실패:", fail, "건 / 일봉 호출:", len(charts), "회")
