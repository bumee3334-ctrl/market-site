# DART 고유번호(8자리)를 종목코드에 연결해 stocks.dart_corp_code 에 저장 (매달 1번, 처음엔 손으로 1번)
import io, urllib.request, zipfile
import xml.etree.ElementTree as ET
from kiwoom import load_env
import sb

KEY = load_env()["DART_API_KEY"]
url = "https://opendart.fss.or.kr/api/corpCode.xml?crtfc_key=" + KEY
with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "market-server/1.0"}), timeout=60) as r:
    data = r.read()
try:
    z = zipfile.ZipFile(io.BytesIO(data))
except zipfile.BadZipFile:
    raise SystemExit("DART 응답이 zip이 아님 (키 확인): " + data[:200].decode(errors="replace"))
root = ET.fromstring(z.read(z.namelist()[0]))
m = {}
for c in root.iter("list"):
    sc = (c.findtext("stock_code") or "").strip()
    cc = (c.findtext("corp_code") or "").strip()
    if len(sc) == 6 and len(cc) == 8:
        m[sc] = cc

stocks = []
for off in range(0, 20000, 1000):
    page = sb.get("stocks", f"select=stock_code,name,market,dart_corp_code&kind=in.(일반,우선주,스팩)&order=stock_code&limit=1000&offset={off}") or []
    stocks += page
    if len(page) < 1000:
        break
def corp_of(code):
    # 우선주(예: 005935)는 DART 목록에 없으므로 본주(005930)의 고유번호를 씀
    return m.get(code) or m.get(code[:-1] + "0")


rows = [{"stock_code": s["stock_code"], "name": s["name"], "market": s["market"], "dart_corp_code": corp_of(s["stock_code"])}
        for s in stocks if corp_of(s["stock_code"]) and s.get("dart_corp_code") != corp_of(s["stock_code"])]
if rows:
    sb.upsert("stocks", rows, "stock_code")
print("DART 목록:", len(m), "/ 우리 종목:", len(stocks), "/ 새로 연결:", len(rows))
