# 원·달러 환율 저장 (평일 16:12, 지수 저장 뒤). 야후 파이낸스(KRW=X) 비공식 주소 사용
# - market_index 표에 index_name '원·달러'로 저장 → 탐구 노트 0절에 자동으로 들어감
# - 등락률: 직전 거래일에 우리가 저장한 값 대비 (없으면 야후의 전일 종가 대비)
# - 오늘 순위가 없으면 휴장일로 보고 건너뜀. 야후가 막히면 저장 안 함 → 노트에 '데이터 누락: 원·달러 환율'
import json, sys, urllib.request
from datetime import datetime, timedelta, timezone
import sb

KST = timezone(timedelta(hours=9))
today = datetime.now(KST).date().isoformat()
if "--force" not in sys.argv and not sb.get("rankings", f"select=rank&trade_date=eq.{today}&limit=1"):
    raise SystemExit

URL = "https://query1.finance.yahoo.com/v8/finance/chart/KRW=X?range=5d&interval=1d"
req = urllib.request.Request(URL, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                                           "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"})
try:
    with urllib.request.urlopen(req, timeout=20) as r:
        meta = json.loads(r.read().decode())["chart"]["result"][0]["meta"]
except Exception as e:
    print(today, "환율 받기 실패:", type(e).__name__, str(e)[:120])
    raise SystemExit(1)

price = meta.get("regularMarketPrice")
if not price:
    print(today, "환율 값 없음:", meta)
    raise SystemExit(1)
price = round(float(price), 2)

prev = sb.get("market_index", f"select=close&index_name=eq.원·달러&trade_date=lt.{today}"
              "&order=trade_date.desc&limit=1") or []
base = float(prev[0]["close"]) if prev and prev[0].get("close") else meta.get("chartPreviousClose") or meta.get("previousClose")
chg = round((price / float(base) - 1) * 100, 2) if base else None

sb.upsert("market_index", [{"trade_date": today, "index_name": "원·달러", "close": price, "change_rate": chg}],
          "trade_date,index_name")
print(today, "환율 저장:", price, "원", chg, "%", "(기준: 우리 저장값)" if prev else "(기준: 야후 전일 종가)")
