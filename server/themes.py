# 키움 테마 등락(ka90001), 상위 10개 테마 구성 종목(ka90002), 상한가 종목(ka10017) 저장 (평일 16:13)
# 오늘 순위가 없으면 휴장일로 보고 건너뜀. 키움 호출은 0.4초 간격
import time
from datetime import datetime, timedelta, timezone
from kiwoom import call
import sb

KST = timezone(timedelta(hours=9))
today = datetime.now(KST).date().isoformat()
if not sb.get("rankings", f"select=rank&trade_date=eq.{today}&limit=1"):
    raise SystemExit


def num(s, absval=False):
    s = (s or "").replace("+", "").replace(",", "").strip()
    try:
        v = float(s)
    except ValueError:
        return None
    return abs(v) if absval else v


def to_int(v):
    return int(v) if v is not None else None


def pages(api_id, path, body, key, max_pages=10):
    out, nk = [], None
    for _ in range(max_pages):
        d, h = call(api_id, path, body, nk)
        if d.get("return_code") != 0:
            print(api_id, "실패:", d.get("return_msg"))
            break
        out += d.get(key) or []
        nk = h.get("next-key")
        time.sleep(0.4)
        if h.get("cont-yn") != "Y" or not nk:
            break
    return out


# 1) 테마 등락 (전체, 등락률 높은 순). date_tp=5 → 기간수익률은 5일
th = pages("ka90001", "/api/dostk/thme",
           {"qry_tp": "0", "date_tp": "5", "flu_pl_amt_tp": "3", "stex_tp": "1"}, "thema_grp")
rows, seen = [], set()
for i, t in enumerate(th):
    code = (t.get("thema_grp_cd") or "").strip()
    if not code or code in seen:
        continue
    seen.add(code)
    rows.append({"trade_date": today, "theme_code": code, "theme_name": (t.get("thema_nm") or "").strip(),
                 "rank": len(rows) + 1, "stock_num": to_int(num(t.get("stk_num"))),
                 "change_rate": num(t.get("flu_rt")), "rising": to_int(num(t.get("rising_stk_num"))),
                 "falling": to_int(num(t.get("fall_stk_num"))), "period_return_5d": num(t.get("dt_prft_rt")),
                 "main_stocks": (t.get("main_stk") or "").strip()})
if rows:
    sb.delete("themes_daily", f"trade_date=eq.{today}")
    sb.insert("themes_daily", rows)

# 2) 상위 10개 테마 구성 종목
mem = []
for r in rows[:10]:
    for s in pages("ka90002", "/api/dostk/thme",
                   {"date_tp": "1", "thema_grp_cd": r["theme_code"], "stex_tp": "1"}, "thema_comp_stk", 3):
        code = (s.get("stk_cd") or "").strip()[:7]
        if code:
            mem.append({"trade_date": today, "theme_code": r["theme_code"], "stock_code": code,
                        "stock_name": (s.get("stk_nm") or "").strip(), "change_rate": num(s.get("flu_rt"))})
if mem:
    mem = list({(m["theme_code"], m["stock_code"]): m for m in mem}.values())
    sb.delete("theme_members", f"trade_date=eq.{today}")
    sb.insert("theme_members", mem)

# 3) 상한가 종목 (공식)
lu = pages("ka10017", "/api/dostk/stkinfo",
           {"mrkt_tp": "000", "updown_tp": "1", "sort_tp": "3", "stk_cnd": "0", "trde_qty_tp": "00000",
            "crd_cnd": "0", "trde_gold_tp": "0", "stex_tp": "1"}, "updown_pric", 3)
lrows = []
for s in lu:
    code = (s.get("stk_cd") or "").strip()[:7]
    if code:
        lrows.append({"trade_date": today, "stock_code": code, "stock_name": (s.get("stk_nm") or "").strip(),
                      "price": to_int(num(s.get("cur_prc"), absval=True)), "change_rate": num(s.get("flu_rt")),
                      "streak": to_int(num(s.get("cnt")))})
lrows = list({x["stock_code"]: x for x in lrows}.values())
sb.delete("limit_ups", f"trade_date=eq.{today}")
if lrows:
    sb.insert("limit_ups", lrows)

print(today, "테마:", len(rows), "/ 구성 종목:", len(mem), "/ 상한가:", len(lrows))
