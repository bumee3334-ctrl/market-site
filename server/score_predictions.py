# 예측 채점 (평일 16:12). 오늘이 거래일(오늘 순위 있음)이면, 오늘 이전 노트의 채점 안 된 종목 예측을
# 키움 ka10001 오늘 등락률로 채점: 상승 예측은 >0% 맞음, 하락 예측은 <0% 맞음, 0%나 값 없음은 판정 불가
import time
from datetime import datetime, timedelta, timezone
from kiwoom import call
import sb

KST = timezone(timedelta(hours=9))
today = datetime.now(KST).date().isoformat()
if not sb.get("rankings", f"select=rank&trade_date=eq.{today}&limit=1"):
    raise SystemExit

open_ = sb.get("predictions", f"select=id,stock_code,theme_code,direction,target_type&verdict=is.null&note_date=lt.{today}&limit=500") or []
themes = {t["theme_code"]: t for t in (sb.get("themes_daily", f"select=theme_code,rank,change_rate&trade_date=eq.{today}&limit=2000") or [])}
if not open_:
    raise SystemExit
cache, done = {}, 0
for p in open_:
    if p["target_type"] == "테마":
        # 기준서 채점 규칙: 상승(이어짐) = 등락률 > 0% 그리고 등락률 상위 20개 안, 하락(꺼짐) = 등락률 < 0%
        t = themes.get(p.get("theme_code") or "")
        ch = t["change_rate"] if t else None
        if ch is None or ch == 0:
            v = "판정 불가"
        elif p["direction"] == "상승":
            v = "맞음" if ch > 0 and (t["rank"] or 999) <= 20 else "틀림"
        else:
            v = "맞음" if ch < 0 else "틀림"
    elif not p.get("stock_code"):
        v, ch = "판정 불가", None
    else:
        code = p["stock_code"]
        if code not in cache:
            d, _ = call("ka10001", "/api/dostk/stkinfo", {"stk_cd": code})
            s = (d.get("flu_rt") or "").replace("+", "").strip()
            try:
                cache[code] = float(s) if d.get("return_code") == 0 else None
            except ValueError:
                cache[code] = None
            time.sleep(0.4)
        ch = cache[code]
        if ch is None or ch == 0:
            v = "판정 불가"
        elif p["direction"] == "상승":
            v = "맞음" if ch > 0 else "틀림"
        else:
            v = "맞음" if ch < 0 else "틀림"
    sb._req("PATCH", f"predictions?id=eq.{p['id']}",
            {"result_date": today, "result_change": ch, "verdict": v,
             "scored_at": datetime.now(timezone.utc).isoformat()}, "return=minimal")
    done += 1
print(today, "채점:", done, "건")
