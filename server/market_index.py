# 코스피·코스닥 종합지수 마감 값 저장 (평일 16:11, 순위 저장 뒤). 오늘 순위가 없으면 휴장일로 보고 건너뜀
import time
from datetime import datetime, timedelta, timezone
from kiwoom import call
import sb

KST = timezone(timedelta(hours=9))
today = datetime.now(KST).date().isoformat()
if not sb.get("rankings", f"select=rank&trade_date=eq.{today}&limit=1"):
    raise SystemExit


def num(s):
    s = (s or "").replace("+", "").replace(",", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


rows = []
for name, mrkt, code in (("코스피", "0", "001"), ("코스닥", "1", "101")):
    d, _ = call("ka20001", "/api/dostk/sect", {"mrkt_tp": mrkt, "inds_cd": code})
    if d.get("return_code") != 0:
        print(name, "실패:", d.get("return_msg"))
        continue
    iv = lambda k: int(num(d.get(k))) if num(d.get(k)) is not None else None
    rows.append({"trade_date": today, "index_name": name, "close": abs(num(d.get("cur_prc")) or 0) or None,
                 "change_rate": num(d.get("flu_rt")), "trade_value_mil": iv("trde_prica"),
                 "rising": iv("rising"), "falling": iv("fall"), "upper": iv("upl"), "lower": iv("lst")})
    time.sleep(0.4)
if rows:
    sb.upsert("market_index", rows, "trade_date,index_name")
print(today, "지수 저장:", [(r["index_name"], r["close"], r["change_rate"]) for r in rows])
