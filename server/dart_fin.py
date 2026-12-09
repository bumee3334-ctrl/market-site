# 담은 종목(오늘 + 계속 보기)과 관심종목의 8분기 재무(영업이익·부채비율·유보율)를 DART에서 받아 저장
# - 서버 cron 10분마다 "확인"만 하고, 최신 분기 데이터가 없는 종목만 DART에 요청
# - 최신 분기를 못 받으면(회사가 아직 안 냄) 그 종목은 하루 1번만 다시 시도
import json, time, urllib.parse, urllib.request
from datetime import date, datetime, timedelta, timezone
from kiwoom import load_env
import sb

KST = timezone(timedelta(hours=9))
KEY = load_env()["DART_API_KEY"]
REPRT = {1: "11013", 2: "11012", 3: "11014", 4: "11011"}  # 1분기, 반기, 3분기, 사업보고서
today = datetime.now(KST).date()


def latest_quarter(d):
    # 법정 제출 기한이 지난 가장 최근 분기 (12월 결산 기준)
    y = d.year
    if d >= date(y, 11, 15): return y, 3
    if d >= date(y, 8, 15): return y, 2
    if d >= date(y, 5, 16): return y, 1
    if d >= date(y, 4, 1): return y - 1, 4
    return y - 1, 3


def back(y, q, n):
    out = []
    for _ in range(n):
        out.append((y, q))
        q -= 1
        if q == 0:
            y, q = y - 1, 4
    return out


def amt(s):
    s = (s or "").replace(",", "").strip()
    try:
        return int(float(s))
    except ValueError:
        return None


def fetch(corp, year, q):
    p = urllib.parse.urlencode({"crtfc_key": KEY, "corp_code": corp, "bsns_year": str(year), "reprt_code": REPRT[q]})
    req = urllib.request.Request("https://opendart.fss.or.kr/api/fnlttSinglAcnt.json?" + p, headers={"User-Agent": "market-server/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        d = json.loads(r.read().decode())
    time.sleep(0.3)
    if d.get("status") != "000":
        return None  # 013 = 데이터 없음
    lst = d.get("list") or []
    fs = "CFS" if any(x.get("fs_div") == "CFS" for x in lst) else "OFS"
    acc = {}
    for x in lst:
        if x.get("fs_div") != fs:
            continue
        nm = (x.get("account_nm") or "").replace(" ", "")
        for key, prefix in (("sales", "매출액"), ("op", "영업이익"), ("liab", "부채총계"), ("eq", "자본총계"), ("cap", "자본금")):
            if nm.startswith(prefix) and key not in acc:
                acc[key] = (amt(x.get("thstrm_amount")), amt(x.get("thstrm_add_amount")))
    acc["fs"] = fs
    return acc


def build(corp, latest):
    quarters = back(*latest, 8)
    years = sorted({y for y, _ in quarters})
    rep = {}
    for y in years:
        for q in (1, 2, 3, 4):
            if (y, q) > latest:
                continue
            if q == 4 or (y, q) in quarters or ((y, 4) in quarters and q == 3):
                rep[(y, q)] = fetch(corp, y, q)
    rows = []
    for (y, q) in quarters:
        r = rep.get((y, q))
        if not r:
            continue
        op = r.get("op", (None, None))[0]
        sales = r.get("sales", (None, None))[0]
        if q == 4:  # 사업보고서는 연간 값 → 3분기 누적을 빼서 4분기 3개월 값으로
            r3 = rep.get((y, 3)) or {}
            cum3 = (r3.get("op") or (None, None))[1]
            s3 = (r3.get("sales") or (None, None))[1]
            op = op - cum3 if op is not None and cum3 is not None else None
            sales = sales - s3 if sales is not None and s3 is not None else None
        liab, eq, cap = (r.get("liab") or (None,))[0], (r.get("eq") or (None,))[0], (r.get("cap") or (None,))[0]
        rows.append({
            "year": y, "quarter": q, "fs_div": r["fs"], "sales": sales, "op_profit": op,
            "liabilities": liab, "equity": eq, "capital": cap,
            "debt_ratio": round(liab / eq * 100, 1) if liab is not None and eq else None,
            "reserve_ratio": round((eq - cap) / cap * 100, 1) if eq is not None and cap else None,
        })
    return rows


latest = latest_quarter(today)
target = f"{latest[0]}Q{latest[1]}"
codes = {p["stock_code"] for p in (sb.get("picks", f"select=stock_code&or=(pick_date.eq.{today.isoformat()},keep.is.true)&limit=1000") or [])}
codes |= {w["stock_code"] for w in (sb.get("watchlist", "select=stock_code&limit=1000") or [])}
if not codes:
    raise SystemExit
clist = ",".join(sorted(codes))
have = {(r["stock_code"]) for r in (sb.get("stock_quarterly", f"select=stock_code&year=eq.{latest[0]}&quarter=eq.{latest[1]}&stock_code=in.({clist})") or [])}
tried = {a["stock_code"] for a in (sb.get("dart_attempts", f"select=stock_code&target=eq.{target}&last_attempt=eq.{today.isoformat()}&stock_code=in.({clist})") or [])}
corp = {s["stock_code"]: s.get("dart_corp_code") for s in (sb.get("stocks", f"select=stock_code,dart_corp_code&stock_code=in.({clist})") or [])}

done = 0
for code in sorted(codes - have - tried):
    cc = corp.get(code)
    note, ok = None, False
    if not cc:
        note = "DART 고유번호 없음"
    else:
        try:
            rows = build(cc, latest)
            if rows:
                for r in rows:
                    r["stock_code"] = code
                    r["updated_at"] = datetime.now(timezone.utc).isoformat()
                sb.upsert("stock_quarterly", rows, "stock_code,year,quarter")
                ok = any(r["year"] == latest[0] and r["quarter"] == latest[1] for r in rows)
                note = f"{len(rows)}분기 저장"
                done += 1
            else:
                note = "DART 데이터 없음"
        except Exception as e:
            note = f"오류: {e}"[:200]
    sb.upsert("dart_attempts", [{"stock_code": code, "target": target, "last_attempt": today.isoformat(), "ok": ok, "note": note}], "stock_code")
    print(code, note)
if done:
    print(datetime.now(KST).strftime("%m/%d %H:%M"), "DART 재무 갱신:", done, "종목 (최신", target + ")")
