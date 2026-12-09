// 시황 노트 사이트 1차 버전
// 읽기: Supabase 공개키(publishable)로 직접 읽음 (RLS 읽기 정책)
// 쓰기(담기): /api/picks 를 거침 (비밀번호 확인 뒤 서버가 비밀키로 저장)

const SB_URL = "https://vsfywfahdoophsxnyimn.supabase.co";
const SB_KEY = "sb_publishable_pGks-JRbra2lj1ZNYHkUEg_zV_42YWI"; // 공개용 키 (브라우저에 두는 키)

const RANK_DEFAULT_INCLUDE = { "거래대금": true, "거래량": false, "상승률": false };
const SHOW_TOP = 50;
const NEW_ENTRY_DAYS = 5;
const NEWS_HOURS = 36;  // 전체 뉴스 화면
const PICKS_HOURS = 168; // 선별 뉴스 화면 (7일)
const LS = "market-site:";

const state = {
  tab: "market",
  rankList: "거래대금",
  rankInclude: { ...RANK_DEFAULT_INCLUDE },
  rankings: [], rankDate: null, prevDates: [], prevSets: {}, materials: new Map(),
  stocks: new Map(), // code -> {name, kind, audit_info}
  news: [], keywords: [], kwFilter: new Set(),
  newsMode: "picks", picks2: [], typeFilter: new Set(),
  picks: [], picksDate: null, fund: new Map(), openFund: new Set(),
};

// ---------- 공통 ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n) => (n == null || isNaN(n) ? "-" : Math.round(n).toLocaleString("ko-KR"));
const lsGet = (k, d) => { try { const v = localStorage.getItem(LS + k); return v == null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch {} };

function kstDate(d = new Date()) {
  return new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
}
function kstTime(iso) {
  const d = new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString();
  return { date: d.slice(0, 10), hm: d.slice(11, 16) };
}
function toast(msg, actionLabel, action) {
  const t = $("#toast");
  t.textContent = msg;
  if (actionLabel) {
    const b = document.createElement("button");
    b.textContent = actionLabel; b.className = "toast-btn";
    b.onclick = () => { t.classList.remove("on", "act"); action(); };
    t.append(" ", b);
  }
  t.classList.toggle("act", !!actionLabel);
  t.classList.add("on");
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove("on", "act"), actionLabel ? 6000 : 1800);
}

async function sb(path) {
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { headers: { apikey: SB_KEY } });
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
const inList = (arr) => `(${arr.map((v) => `"${String(v).replace(/"/g, "")}"`).join(",")})`;

// ---------- 탭 ----------
function defaultTab() {
  // 시간으로 기본 탭만 정함. 잠그지 않음. 지금은 ①만 완성이라 항상 ①
  return lsGet("tab", "market");
}
function showTab(t) {
  state.tab = t; lsSet("tab", t);
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === t));
  document.querySelectorAll(".tab").forEach((s) => s.classList.toggle("on", s.id === "tab-" + t));
}

// ---------- 종목 목록 (자동완성, 구분, 감리) ----------
async function loadStocks() {
  const all = [];
  for (let off = 0; off < 10000; off += 1000) {
    const page = await sb(`stocks?select=stock_code,name,kind,audit_info&order=stock_code&limit=1000&offset=${off}`);
    all.push(...page);
    if (page.length < 1000) break;
  }
  state.stocks = new Map(all.map((s) => [s.stock_code, s]));
  const opts = all
    .filter((s) => s.kind !== "ETN")
    .map((s) => `<option value="${esc(s.name)} (${esc(s.stock_code)})"></option>`)
    .join("");
  $("#stock-options").innerHTML = opts;
}
function auditBadge(code) {
  const a = state.stocks.get(code)?.audit_info;
  if (!a || a === "정상") return "";
  const bad = /거래정지|관리종목|정리매매|상장폐지/.test(a);
  return `<span class="badge ${bad ? "bad" : "caution"}">${esc(a)}</span>`;
}
function isBad(code) {
  return /거래정지|관리종목|정리매매|상장폐지/.test(state.stocks.get(code)?.audit_info || "");
}

// ---------- 순위 ----------
async function loadRankings() {
  const dates = await sb(`rankings?select=trade_date&list_type=eq.거래대금&rank=eq.1&order=trade_date.desc&limit=${NEW_ENTRY_DAYS + 1}`);
  if (!dates.length) { state.rankings = []; return; }
  state.rankDate = dates[0].trade_date;
  state.prevDates = dates.slice(1).map((d) => d.trade_date);
  const [rk, mats] = await Promise.all([
    sb(`rankings?select=list_type,rank,stock_code,stock_name,price,change_rate,volume,trade_value_mil&trade_date=eq.${state.rankDate}&order=rank.asc&limit=1000`),
    sb(`stock_materials?select=stock_code,material_type,headline,url,news_count,method&trade_date=eq.${state.rankDate}&limit=1000`),
  ]);
  state.rankings = rk;
  state.materials = new Map(mats.map((m) => [m.stock_code, m]));
  // 신규 진입: 직전 거래일들의 (ETF 등 뺀) 50위 안에 한 번도 없던 종목
  state.prevSets = {};
  if (state.prevDates.length) {
    for (const lt of ["거래대금", "거래량"]) {
      const rows = await sb(`rankings?select=trade_date,stock_code,rank&list_type=eq.${lt}&trade_date=in.${inList(state.prevDates)}&rank=lte.200&order=trade_date.desc,rank.asc&limit=1000`);
      const set = new Set();
      const perDay = {};
      for (const r of rows) {
        const k = state.stocks.get(r.stock_code)?.kind;
        if (k && k !== "일반") continue;
        perDay[r.trade_date] = (perDay[r.trade_date] || 0) + 1;
        if (perDay[r.trade_date] <= SHOW_TOP) set.add(r.stock_code);
      }
      state.prevSets[lt] = set;
    }
  }
}
function matCell(code) {
  const m = state.materials.get(code);
  if (!m || !m.news_count) return `<span class="muted" title="${esc(code)} · 기사 없음">-</span>`;
  const label = m.material_type || "기사";
  const tip = `${code} · ${m.method === "제목 규칙" ? "제목으로 추정" : m.method} · 기사 ${m.news_count}건\n${m.headline || ""}`;
  return `<a class="mat-link ${m.material_type ? "" : "muted"}" href="${esc(m.url || "#")}" target="_blank" rel="noopener" title="${esc(tip)}">${esc(label)}</a>`;
}
function renderRankings() {
  document.querySelectorAll("#rank-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.list === state.rankList));
  const inc = state.rankInclude[state.rankList];
  $("#rank-etf").checked = inc;
  $("#rank-date").textContent = state.rankDate ? `${state.rankDate} 마감 기준 · KRX` : "";
  const lt = state.rankList;
  let rows = state.rankings.filter((r) => r.list_type === lt);
  if (!inc) rows = rows.filter((r) => (state.stocks.get(r.stock_code)?.kind || "일반") === "일반");
  rows = rows.slice(0, SHOW_TOP);
  const prev = state.prevSets[lt];
  const nDays = state.prevDates.length;
  $("#rank-note").textContent =
    lt === "상승률" ? "목록만 (별도 조사 없음)" :
    nDays ? `신규 = 직전 ${nDays}거래일의 50위(ETF 등 제외) 안에 없던 종목${nDays < NEW_ENTRY_DAYS ? ` · 데이터가 ${NEW_ENTRY_DAYS}일 쌓이면 정확해짐` : ""}` :
    "신규 진입은 데이터가 하루 더 쌓이면 표시됨";
  if (!rows.length) { $("#rank-list").innerHTML = `<div class="empty-line">아직 저장된 순위가 없습니다.</div>`; return; }
  const valCol = lt === "거래량" ? "거래량(만주)" : "거래대금(억)";
  const html = rows.map((r, i) => {
    const s = state.stocks.get(r.stock_code);
    const kind = s?.kind && s.kind !== "일반" ? `<span class="badge kind">${esc(s.kind)}</span>` : "";
    const isNew = prev && lt !== "상승률" && (s?.kind || "일반") === "일반" && !prev.has(r.stock_code);
    const big = r.trade_value_mil >= 1e6 ? `<span class="badge big">1조↑</span>` : "";
    const chg = Number(r.change_rate);
    const cls = chg > 0 ? "up" : chg < 0 ? "down" : "";
    const val = lt === "거래량" ? fmt(r.volume / 1e4) : fmt(r.trade_value_mil / 100);
    const name = s?.name || r.stock_name;
    return `<tr>
      <td>${i + 1}</td>
      <td class="l"><span class="${isBad(r.stock_code) ? "name-bad" : ""}">${esc(name)}</span>${kind}${isNew ? `<span class="badge new">신규</span>` : ""}${big}${auditBadge(r.stock_code)}</td>
      <td class="l mat">${matCell(r.stock_code)}</td>
      <td class="${cls}">${chg > 0 ? "+" : ""}${isNaN(chg) ? "-" : chg.toFixed(2)}%</td>
      <td>${val}</td>
      <td><button class="small" data-pick="${esc(r.stock_code)}" data-name="${esc(name)}" data-src="${esc(lt)}">담기</button></td>
    </tr>`;
  }).join("");
  $("#rank-list").innerHTML = `<table class="rank"><thead><tr><th>#</th><th class="l">종목</th><th class="l" title="종목 뉴스 제목으로 추정한 기준서 재료 대분류. 마우스를 올리면 근거 기사">재료</th><th>등락률</th><th>${valCol}</th><th></th></tr></thead><tbody>${html}</tbody></table>`;
}

// ---------- 뉴스 ----------
async function loadNewsPicks() {
  const since = new Date(Date.now() - PICKS_HOURS * 3600e3).toISOString();
  const all = [];
  for (let off = 0; off < 5000; off += 1000) {
    const page = await sb(`news_picks?select=id,review_id,material_type,stocks,reason,importance,created_at,news(title,url,publisher,published_at),news_reviews(window_end,reviewed_count)&created_at=gte.${since}&hidden=is.false&order=review_id.desc,importance.desc,id.asc&limit=1000&offset=${off}`);
    all.push(...page);
    if (page.length < 1000) break;
  }
  state.picks2 = all;
}
function stockCodeByName(names) {
  const first = String(names || "").split(",")[0].trim();
  if (!first) return null;
  for (const s of state.stocks.values()) if (s.name === first) return s;
  return null;
}
function renderPicksNews() {
  const q = $("#news-q").value.trim();
  const topOnly = $("#news-hl").checked;
  const counts = {};
  for (const p of state.picks2) { const t = p.material_type || "기타"; counts[t] = (counts[t] || 0) + 1; }
  const types = Object.keys(counts).sort((x, y) => counts[y] - counts[x]);
  $("#kw-chips").innerHTML =
    `<span class="chip ${state.typeFilter.size === 0 ? "on" : ""}" data-type="">전체 ${state.picks2.length}</span>` +
    types.map((t) => `<span class="chip ${state.typeFilter.has(t) ? "on" : ""}" data-type="${esc(t)}">${esc(t)} ${counts[t]}</span>`).join("");
  const today = kstDate();
  const batches = new Map();
  for (const p of state.picks2) {
    const n = p.news || {};
    if (state.typeFilter.size && !state.typeFilter.has(p.material_type || "기타")) continue;
    if (topOnly && p.importance < 3) continue;
    if (q && !`${n.title} ${p.reason || ""} ${p.stocks || ""}`.includes(q)) continue;
    if (!batches.has(p.review_id)) batches.set(p.review_id, []);
    batches.get(p.review_id).push(p);
  }
  const out = [];
  for (const items of batches.values()) {
    const rv = items[0].news_reviews || {};
    const t = rv.window_end ? kstTime(rv.window_end) : null;
    const when = t ? (t.date === today ? t.hm : `${t.date.slice(5).replace("-", "/")} ${t.hm}`) : "";
    out.push(`<div class="batch-head">${esc(when)} 선별 <span class="muted">· ${rv.reviewed_count ?? "?"}건 중 ${items.length}건</span></div>`);
    for (const p of items) {
      const n = p.news || {};
      const s = stockCodeByName(p.stocks);
      out.push(`<div class="news pick-news imp${p.importance}">
        <div class="line">
          <span class="time stars">${"★".repeat(p.importance)}</span>
          <a href="${esc(n.url)}" target="_blank" rel="noopener">${p.material_type ? `<span class="mtype">${esc(p.material_type)}</span>` : ""}${esc(n.title)}</a>
          <span class="pub">${esc(n.publisher || "")}</span>
          <button class="small" data-pick="${esc(s ? s.stock_code : "")}" data-name="${esc(s ? s.name : "")}" data-reason="${esc(p.reason || n.title)}" data-src="선별">담기</button>
          <button class="small del-news" data-hide="${p.id}" title="이 뉴스 지우기">×</button>
        </div>
        <div class="why">${p.stocks ? `<b>${esc(p.stocks)}</b> · ` : ""}${esc(p.reason || "")}</div>
      </div>`);
    }
  }
  $("#news-list").innerHTML = out.length ? out.join("") : `<div class="empty-line">${state.picks2.length ? "조건에 맞는 선별 뉴스가 없습니다." : "아직 선별된 뉴스가 없습니다. 평일 07:30부터 선별됩니다."}</div>`;
}
function setNewsMode(mode) {
  state.newsMode = mode; lsSet("newsMode", mode);
  const all = mode === "all";
  $("#news-title").textContent = all ? "전체 뉴스" : "Claude 선별 뉴스";
  $("#news-mode").textContent = all ? "선별" : "전체";
  $("#news-mode").classList.toggle("on", all);
  $("#news-hl-label").textContent = all ? "강조만" : "★★★만";
  $("#news-hl").checked = false;
  renderNewsAny();
}
function renderNewsAny() { state.newsMode === "all" ? renderNews() : renderPicksNews(); }
async function loadNews() {
  const since = new Date(Date.now() - NEWS_HOURS * 3600e3).toISOString();
  const kws = await sb(`keywords?select=id,keyword&active=eq.true&order=id`);
  const news = [];
  for (let off = 0; off < 5000; off += 1000) { // 한 번에 1000건까지만 주므로 나눠 받음
    const page = await sb(`news?select=id,title,url,publisher,published_at,group_key,highlights,news_keywords(keyword_id)&published_at=gte.${since}&order=published_at.desc,id.desc&limit=1000&offset=${off}`);
    news.push(...page);
    if (page.length < 1000) break;
  }
  state.keywords = kws;
  state.news = news;
}
function renderKwChips() {
  const counts = {};
  for (const n of state.news) for (const k of n.news_keywords || []) counts[k.keyword_id] = (counts[k.keyword_id] || 0) + 1;
  $("#kw-chips").innerHTML =
    `<span class="chip ${state.kwFilter.size === 0 ? "on" : ""}" data-kw="">전체 ${state.news.length}</span>` +
    state.keywords.map((k) => `<span class="chip ${state.kwFilter.has(k.id) ? "on" : ""}" data-kw="${k.id}">${esc(k.keyword.replace(/"/g, ""))} ${counts[k.id] || 0}</span>`).join("");
}
function renderNews() {
  renderKwChips();
  const q = $("#news-q").value.trim();
  const hlOnly = $("#news-hl").checked;
  const kwName = Object.fromEntries(state.keywords.map((k) => [k.id, k.keyword.replace(/"/g, "")]));
  const groups = new Map();
  for (const n of state.news) {
    const key = n.group_key || "n" + n.id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(n);
  }
  const today = kstDate();
  const out = [];
  for (const items of groups.values()) {
    const kwIds = new Set(items.flatMap((n) => (n.news_keywords || []).map((k) => k.keyword_id)));
    const hls = [...new Set(items.flatMap((n) => n.highlights || []))];
    if (state.kwFilter.size && ![...state.kwFilter].some((id) => kwIds.has(id))) continue;
    if (hlOnly && !hls.length) continue;
    if (q && !items.some((n) => n.title.includes(q))) continue;
    const top = items[0];
    const t = kstTime(top.published_at);
    const when = t.date === today ? t.hm : t.date.slice(5).replace("-", "/");
    const rest = items.slice(1);
    out.push(`<div class="news">
      <div class="line">
        <span class="time">${when}</span>
        <a href="${esc(top.url)}" target="_blank" rel="noopener">${hls.map((h) => `<span class="hl">${esc(h)}</span>`).join("")}${esc(top.title)}</a>
        <span class="pub">${esc(top.publisher || "")}${[...kwIds].slice(0, 2).map((id) => `<span class="kw">#${esc(kwName[id] || "")}</span>`).join("")}</span>
        <button class="small" data-pick="" data-reason="${esc(top.title)}" data-src="뉴스">담기</button>
      </div>
      ${rest.length ? `<div class="more" data-more>비슷한 기사 ${rest.length}건 ▾</div>
      <div class="sub" hidden>${rest.map((n) => `<div><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a> <span class="pub">${esc(n.publisher || "")}</span></div>`).join("")}</div>` : ""}
    </div>`);
  }
  $("#news-list").innerHTML = out.length ? out.join("") : `<div class="empty-line">조건에 맞는 뉴스가 없습니다.</div>`;
}

// ---------- 모바일로 옮길 종목 ----------
async function loadPicks() {
  const day = state.picksDate || kstDate();
  const today = kstDate();
  let rows;
  if (day === today) {
    rows = await sb(`picks?select=*&or=(pick_date.eq.${today},keep.is.true)&order=picked_at.asc&limit=500`);
    // 같은 종목이 오늘 다시 담겼으면 오늘 것만
    const byCode = new Map();
    for (const r of rows) {
      const prev = byCode.get(r.stock_code);
      if (!prev || r.pick_date >= prev.pick_date) byCode.set(r.stock_code, r);
    }
    rows = [...byCode.values()];
  } else {
    rows = await sb(`picks?select=*&pick_date=eq.${day}&order=picked_at.asc&limit=500`);
  }
  state.picks = rows;
  const codes = [...new Set(rows.map((r) => r.stock_code))];
  if (codes.length) {
    const q = await sb(`stock_quarterly?stock_code=in.${inList(codes)}&select=stock_code,year,quarter,fs_div,op_profit,debt_ratio,reserve_ratio,updated_at&order=year.desc,quarter.desc&limit=2000`);
    const m = new Map();
    for (const r of q) { if (!m.has(r.stock_code)) m.set(r.stock_code, []); if (m.get(r.stock_code).length < 8) m.get(r.stock_code).push(r); }
    state.fund = m;
  }
}
function fundCard(code) {
  const rows = (state.fund.get(code) || []).slice().reverse(); // 오래된 분기 → 최신 분기
  if (!rows.length) return `<div class="fund muted">재무 흐름 준비 중입니다. 서버가 10분 안에 DART에서 8분기를 받아 옵니다. (DART에 없는 종목은 표시되지 않음)</div>`;
  const eok = (v) => (v == null ? "-" : Math.round(v / 1e8).toLocaleString("ko-KR"));
  const pct = (v) => (v == null ? "-" : Number(v).toLocaleString("ko-KR", { maximumFractionDigits: 0 }));
  const head = rows.map((r) => `<th>${String(r.year).slice(2)}.${r.quarter}Q</th>`).join("");
  const op = rows.map((r) => `<td class="${r.op_profit < 0 ? "down" : ""}">${eok(r.op_profit)}</td>`).join("");
  const debt = rows.map((r) => `<td class="${r.debt_ratio > 200 ? "warn-cell" : ""}">${pct(r.debt_ratio)}</td>`).join("");
  const res = rows.map((r) => `<td>${pct(r.reserve_ratio)}</td>`).join("");
  const last = rows[rows.length - 1];
  return `<div class="fund">
    <table class="qtab"><thead><tr><th class="l">${last.fs_div === "CFS" ? "연결" : "별도"}</th>${head}</tr></thead>
    <tbody>
      <tr><td class="l">영업이익(억)</td>${op}</tr>
      <tr><td class="l">부채비율(%)</td>${debt}</tr>
      <tr><td class="l">유보율(%)</td>${res}</tr>
    </tbody></table>
    <div class="fund-note muted">DART 분기 보고서 · 영업이익은 분기(3개월) 값 · 부채비율 200% 초과는 붉게 · 유보율 = (자본총계−자본금)/자본금</div>
  </div>`;
}
function renderPicks() {
  const today = kstDate();
  const isToday = (state.picksDate || today) === today;
  if (!state.picks.length) {
    $("#picks-list").innerHTML = `<div class="empty-line">${isToday ? "오늘 담은 종목이 없습니다. 뉴스나 순위의 \"담기\"를 누르세요." : "이 날짜에 담은 종목이 없습니다."}</div>`;
    return;
  }
  $("#picks-list").innerHTML = state.picks.map((p) => {
    const days = Math.round((new Date(today) - new Date(p.first_picked_on)) / 86400e3) + 1;
    const t = kstTime(p.picked_at);
    const since = p.first_picked_on !== today ? ` · ${p.first_picked_on.slice(5).replace("-", "/")}부터 ${days}일째` : "";
    return `<div class="pick ${p.moved ? "moved" : ""}" data-id="${p.id}">
      <input type="checkbox" data-act="moved" ${p.moved ? "checked" : ""} title="모바일에 옮김">
      <span class="name"><b class="fund-toggle ${isBad(p.stock_code) ? "name-bad" : ""}" data-act="fund" title="눌러서 재무 요약 보기">${esc(p.stock_name || p.stock_code)}</b> <span class="muted">${esc(p.stock_code)}</span>${auditBadge(p.stock_code)}</span>
      <span class="reason" title="${esc(p.reason || "")}">${esc(p.reason || "")}</span>
      <span class="meta">${t.date === today ? t.hm : t.date.slice(5)}${since}</span>
      <span class="tools">
        <label class="switch"><input type="checkbox" data-act="keep" ${p.keep ? "checked" : ""}>계속 보기</label>
        <button class="small" data-act="copy">코드 복사</button>
        <button class="small" data-act="del" title="목록에서 지우기">×</button>
      </span>
      ${state.openFund.has(p.stock_code) ? fundCard(p.stock_code) : ""}
    </div>`;
  }).join("");
}

// 비밀번호
function getPass() { return lsGet("pickPass", ""); }
function askPass() {
  return new Promise((resolve) => {
    const d = $("#pass-dialog");
    $("#pass-input").value = ""; $("#pass-msg").textContent = "";
    d.showModal();
    $("#pass-cancel").onclick = () => { d.close(); resolve(false); };
    $("#pass-form").onsubmit = async (e) => {
      e.preventDefault();
      const pw = $("#pass-input").value;
      const ok = await api({ action: "check" }, pw).then(() => true).catch(() => false);
      if (!ok) { $("#pass-msg").textContent = "비밀번호가 맞지 않습니다."; return; }
      lsSet("pickPass", pw); d.close(); resolve(true);
    };
  });
}
async function api(body, pass = getPass()) {
  const r = await fetch("/api/picks", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-pick-pass": pass },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) { lsSet("pickPass", ""); throw Object.assign(new Error("비밀번호"), { auth: true }); }
  if (!r.ok) throw new Error(j.error || `오류 ${r.status}`);
  return j;
}
async function withPass(fn) {
  if (!getPass() && !(await askPass())) return;
  try { return await fn(); }
  catch (e) {
    if (e.auth && (await askPass())) return fn();
    toast(e.auth ? "비밀번호가 필요합니다" : e.message);
  }
}

function parseStockInput(v) {
  v = v.trim();
  const m = v.match(/\(([0-9A-Z]{6,7})\)\s*$/);
  if (m && state.stocks.has(m[1])) return state.stocks.get(m[1]);
  if (state.stocks.has(v)) return state.stocks.get(v);
  for (const s of state.stocks.values()) if (s.name === v) return s;
  return null;
}
function openPickDialog({ code = "", name = "", reason = "", source = "직접" } = {}) {
  const d = $("#pick-dialog");
  $("#pd-stock").value = code ? `${name} (${code})` : "";
  $("#pd-reason").value = reason;
  $("#pd-source").value = source;
  $("#pd-msg").textContent = "";
  d.showModal();
  (code ? $("#pd-reason") : $("#pd-stock")).focus();
}
async function submitPick() {
  const s = parseStockInput($("#pd-stock").value);
  if (!s) { $("#pd-msg").textContent = "목록에서 종목을 골라 주세요."; return; }
  const reason = $("#pd-reason").value.trim() || ($("#pd-source").value === "직접" ? "" : $("#pd-source").value + " 목록");
  $("#pick-dialog").close();
  await withPass(async () => {
    await api({ action: "add", stock_code: s.stock_code, stock_name: s.name, reason, source: $("#pd-source").value });
    toast(`${s.name} 담음`);
    state.picksDate = null; $("#picks-date").value = kstDate();
    await loadPicks(); renderPicks();
  });
}

// ---------- 손절 계산기 ----------
function calcState() {
  return lsGet("calc", { loss: 200000, cap: 10000000, rows: [{ stock: "", buy: "", stop: "", target: "" }], qRange: "", qPrice: "" });
}
function renderCalc() {
  const c = calcState();
  $("#calc-loss").value = c.loss; $("#calc-cap").value = c.cap;
  $("#q-range").value = c.qRange; $("#q-price").value = c.qPrice;
  $("#calc-rows").innerHTML = c.rows.map((r, i) => `<tr data-i="${i}">
    <td><input class="stock" data-f="stock" value="${esc(r.stock)}" list="stock-options" placeholder="종목"></td>
    <td><input type="number" data-f="buy" value="${esc(r.buy)}"></td>
    <td><input type="number" data-f="stop" value="${esc(r.stop)}"></td>
    <td><input type="number" data-f="target" value="${esc(r.target)}" placeholder="선택"></td>
    <td data-o="gap"></td><td data-o="pct"></td><td data-o="qty"></td><td data-o="real"></td><td data-o="total"></td><td data-o="rr"></td>
    <td><button class="small" data-del="${i}">×</button></td></tr>`).join("");
  computeCalc();
}
function readCalc() {
  const c = calcState();
  c.loss = Number($("#calc-loss").value) || 0;
  c.cap = Number($("#calc-cap").value) || 0;
  c.qRange = $("#q-range").value; c.qPrice = $("#q-price").value;
  c.rows = [...document.querySelectorAll("#calc-rows tr")].map((tr) => {
    const g = (f) => tr.querySelector(`[data-f=${f}]`).value;
    return { stock: g("stock"), buy: g("buy"), stop: g("stop"), target: g("target") };
  });
  lsSet("calc", c);
  return c;
}
function computeCalc() {
  const c = readCalc();
  const qr = Number(c.qRange), qp = Number(c.qPrice);
  if (qr > 0 && c.loss > 0) {
    const exact = c.loss / qr, q = Math.floor(exact);
    $("#q-out").textContent = `${fmt(q)}주 (${exact.toFixed(1)})` + (qp > 0 ? ` · 총 ${fmt(q * qp)}원` : "");
  } else $("#q-out").textContent = "-";
  document.querySelectorAll("#calc-rows tr").forEach((tr, i) => {
    const r = c.rows[i];
    const buy = Number(r.buy), stop = Number(r.stop), target = Number(r.target);
    const o = (k, v) => (tr.querySelector(`[data-o=${k}]`).innerHTML = v);
    tr.classList.remove("over");
    if (!(buy > 0 && stop > 0 && buy > stop)) {
      ["gap", "pct", "qty", "real", "total", "rr"].forEach((k) => o(k, ""));
      if (buy > 0 && stop >= buy) o("gap", `<span class="note">손절가는 매수가보다 낮게</span>`);
      return;
    }
    const gap = buy - stop;
    let qty = Math.floor(c.loss / gap);
    o("gap", fmt(gap));
    o("pct", `-${((gap / buy) * 100).toFixed(1)}%`);
    o("rr", target > buy ? `1 : ${((target - buy) / gap).toFixed(2)}` : "-");
    if (c.cap > 0 && qty * buy > c.cap) {
      const capQty = Math.floor(c.cap / buy);
      tr.classList.add("over");
      o("qty", `${fmt(qty)}<div class="note">상한 안: ${fmt(capQty)}주</div>`);
      o("real", `${fmt(qty * gap)}<div class="note">상한 안: ${fmt(capQty * gap)}</div>`);
      o("total", `${fmt(qty * buy)}<div class="note">상한 초과</div>`);
    } else {
      o("qty", fmt(qty)); o("real", fmt(qty * gap)); o("total", fmt(qty * buy));
    }
  });
}


// ---------- 시황 요약 (최근 탐구 노트 맨 위 '요약 (한눈에)') ----------
async function loadBrief() {
  const d = await sb(`notes?select=note_date,body_md&order=note_date.desc&limit=1`);
  const n = d[0];
  if (!n) { $("#brief-date").textContent = ""; $("#brief-body").innerHTML = `<div class="empty-line">아직 노트가 없습니다.</div>`; return; }
  const wd = "일월화수목금토"[new Date(n.note_date + "T00:00:00+09:00").getDay()];
  $("#brief-date").textContent = `· ${n.note_date.slice(5).replace("-", "/")} (${wd}) 장 마감 기준`;
  const body = n.body_md || "";
  const s = body.search(/^##\s*요약/m);
  if (s < 0) { $("#brief-body").innerHTML = `<div class="empty-line">이 노트에는 요약이 없습니다 (형식 v0.11부터).</div>`; return; }
  const rest = body.slice(s);
  const e = rest.slice(3).search(/^##\s/m);
  const sec = (e < 0 ? rest : rest.slice(0, e + 3)).replace(/^##[^\n]*\n/, "");
  $("#brief-body").innerHTML = mdToHtml(sec);
}

// ---------- 불러오기 ----------
async function loadAll() {
  $("#status").textContent = "불러오는 중…";
  try {
    await loadStocks();
    await Promise.all([loadRankings(), loadNews(), loadNewsPicks(), loadPicks(), loadBrief().catch(console.error)]);
    renderRankings(); renderNewsAny(); renderPicks();
    const last = state.news[0] ? kstTime(state.news[0].published_at).hm : "-";
    $("#status").textContent = `최근 기사 ${last} · ${new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })} 갱신`;
  } catch (e) {
    console.error(e);
    $("#status").textContent = "불러오기 실패: " + e.message;
  }
}
async function refreshLight() {
  try {
    await Promise.all([loadNews(), loadNewsPicks(), loadPicks(), loadBrief().catch(console.error)]);
    renderNewsAny(); renderPicks();
    const last = state.news[0] ? kstTime(state.news[0].published_at).hm : "-";
    $("#status").textContent = `최근 기사 ${last} · ${new Date().toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })} 갱신`;
  } catch (e) { console.error(e); }
}

// ---------- 이벤트 ----------
function bind() {
  $("#tabs").onclick = (e) => { const t = e.target.dataset.tab; if (t) showTab(t); };
  $("#refresh").onclick = loadAll;
  const fold = (v) => { $("#brief-body").hidden = v; $("#brief-fold").textContent = v ? "펼치기" : "접기"; };
  fold(lsGet("briefFold", false));
  $("#brief-fold").onclick = () => { const v = !$("#brief-body").hidden; lsSet("briefFold", v); fold(v); };
  $("#brief-open").onclick = () => document.querySelector('#tabs button[data-tab="note"]').click();
  $("#quiet").checked = lsGet("quiet", false);
  document.body.classList.toggle("quiet", $("#quiet").checked);
  $("#quiet").onchange = (e) => { lsSet("quiet", e.target.checked); document.body.classList.toggle("quiet", e.target.checked); };

  $("#rank-tabs").onclick = (e) => { const l = e.target.dataset.list; if (l) { state.rankList = l; renderRankings(); } };
  $("#rank-etf").onchange = (e) => { state.rankInclude[state.rankList] = e.target.checked; lsSet("rankInclude", state.rankInclude); renderRankings(); };
  state.rankInclude = { ...RANK_DEFAULT_INCLUDE, ...lsGet("rankInclude", {}) };

  $("#news-q").oninput = renderNewsAny;
  $("#news-hl").onchange = renderNewsAny;
  $("#news-mode").onclick = () => setNewsMode(state.newsMode === "all" ? "picks" : "all");
  state.newsMode = lsGet("newsMode", "picks");
  $("#kw-chips").onclick = (e) => {
    const ty = e.target.dataset.type;
    if (ty !== undefined) {
      if (ty === "") state.typeFilter.clear();
      else state.typeFilter.has(ty) ? state.typeFilter.delete(ty) : state.typeFilter.add(ty);
      renderPicksNews(); return;
    }
    const k = e.target.dataset.kw; if (k === undefined) return;
    if (k === "") state.kwFilter.clear();
    else { const id = Number(k); state.kwFilter.has(id) ? state.kwFilter.delete(id) : state.kwFilter.add(id); }
    renderNews();
  };
  $("#news-list").onclick = async (e) => {
    if (e.target.dataset.more !== undefined) { const s = e.target.nextElementSibling; s.hidden = !s.hidden; return; }
    const hid = e.target.dataset.hide;
    if (hid) {
      const id = Number(hid);
      const removed = state.picks2.find((x) => x.id === id);
      await withPass(async () => {
        await api({ action: "hide_news", id, hidden: true });
        state.picks2 = state.picks2.filter((x) => x.id !== id);
        renderPicksNews();
        toast("뉴스를 지웠습니다", "되돌리기", async () => {
          await withPass(async () => {
            await api({ action: "hide_news", id, hidden: false });
            if (removed) { state.picks2.push(removed); state.picks2.sort((x, y) => y.review_id - x.review_id || y.importance - x.importance || x.id - y.id); }
            renderPicksNews();
          });
        });
      });
    }
  };

  // 담기 버튼 (뉴스, 순위 공통)
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-pick]");
    if (!b) return;
    const code = b.dataset.pick;
    openPickDialog({ code, name: b.dataset.name || state.stocks.get(code)?.name || "", reason: b.dataset.reason || "", source: b.dataset.src });
  });
  $("#pick-add").onclick = () => openPickDialog({});
  $("#pd-cancel").onclick = () => $("#pick-dialog").close();
  $("#pick-form").onsubmit = (e) => { e.preventDefault(); submitPick(); };

  $("#picks-date").value = kstDate();
  $("#picks-date").onchange = async (e) => { state.picksDate = e.target.value || null; await loadPicks(); renderPicks(); };
  $("#picks-list").onclick = async (e) => {
    const row = e.target.closest(".pick"); if (!row) return;
    const id = Number(row.dataset.id);
    const p = state.picks.find((x) => x.id === id);
    const act = e.target.dataset.act;
    if (act === "fund") {
      state.openFund.has(p.stock_code) ? state.openFund.delete(p.stock_code) : state.openFund.add(p.stock_code);
      renderPicks(); return;
    }
    if (act === "copy") {
      try { await navigator.clipboard.writeText(p.stock_code); toast(`${p.stock_code} 복사됨`); }
      catch { prompt("복사해서 쓰세요", p.stock_code); }
      return;
    }
    if (act === "del") {
      if (!confirm(`${p.stock_name}을(를) 이 날짜 목록에서 지울까요?`)) return;
      await withPass(async () => { await api({ action: "delete", id }); await loadPicks(); renderPicks(); });
    }
  };
  $("#picks-list").onchange = async (e) => {
    const act = e.target.dataset.act; if (act !== "moved" && act !== "keep") return;
    const id = Number(e.target.closest(".pick").dataset.id);
    const val = e.target.checked;
    await withPass(async () => { await api({ action: "update", id, fields: { [act]: val } }); });
    await loadPicks(); renderPicks();
  };

  // 계산기
  ["#calc-loss", "#calc-cap", "#q-range", "#q-price"].forEach((s) => ($(s).oninput = computeCalc));
  $("#calc-rows").oninput = computeCalc;
  $("#calc-rows").onclick = (e) => {
    const i = e.target.dataset.del; if (i === undefined) return;
    const c = readCalc(); c.rows.splice(Number(i), 1); if (!c.rows.length) c.rows.push({ stock: "", buy: "", stop: "", target: "" });
    lsSet("calc", c); renderCalc();
  };
  $("#calc-add").onclick = () => { const c = readCalc(); c.rows.push({ stock: "", buy: "", stop: "", target: "" }); lsSet("calc", c); renderCalc(); };
}

bind();
setNewsMode(state.newsMode);
showTab(defaultTab());
renderCalc();
loadAll();
setInterval(refreshLight, 5 * 60e3); // 뉴스·담은 종목은 5분마다 새로

// ---------- ② 탐구 노트 ----------
const noteState = { dates: [], date: null, note: null, preds: [], showClaude: false };

function mdToHtml(md) {
  // 노트용 간단 마크다운: 제목, 표, 목록, 문단
  const lines = String(md || "").split("\n");
  const out = [];
  let i = 0;
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\[(.+?)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i++; }
      const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const body = rows.filter((r) => !/^[\s|:-]+$/.test(r));
      const [head, ...rest] = body;
      out.push(`<table class="mdt"><thead><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${
        rest.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    const h = l.match(/^(#{1,4})\s+(.*)/);
    if (h) { out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`); i++; continue; }
    if (/^\s*[-*]\s+/.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*]\s+/, "")); i++; }
      out.push(`<ul>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</ul>`);
      continue;
    }
    if (l.trim()) out.push(`<p>${inline(l)}</p>`);
    i++;
  }
  return out.join("");
}

async function loadNoteDates() {
  const d = await sb(`notes?select=note_date&order=note_date.desc&limit=400`);
  noteState.dates = d.map((x) => x.note_date);
  $("#note-date").innerHTML = noteState.dates.map((x) => `<option value="${x}">${x}</option>`).join("") || `<option>노트 없음</option>`;
  if (!noteState.date && noteState.dates.length) noteState.date = noteState.dates[0];
  if (noteState.date) $("#note-date").value = noteState.date;
}
async function loadNote() {
  if (!noteState.date) { renderNote(); return; }
  const [n, p, acc] = await Promise.all([
    sb(`notes?note_date=eq.${noteState.date}&select=*`),
    sb(`predictions?note_date=eq.${noteState.date}&select=*&order=predictor,id`),
    sb(`predictions?select=predictor,verdict,result_date,id&verdict=in.(맞음,틀림)&order=result_date.desc,id.desc&limit=200`),
  ]);
  noteState.note = n[0] || null;
  noteState.preds = p;
  const by = {};
  for (const r of acc) { (by[r.predictor] ||= []).length < 20 && by[r.predictor].push(r); }
  const pct = (k) => (by[k] && by[k].length ? `${Math.round((100 * by[k].filter((x) => x.verdict === "맞음").length) / by[k].length)}% (${by[k].length}건)` : "-");
  $("#note-acc").textContent = `최근 20건 적중률 · Claude ${pct("Claude")} · 범식 ${pct("범식")}`;
  noteState.showClaude = !!(noteState.note && noteState.note.user_view);
  renderNote();
}
function predRows(list, mine) {
  if (!list.length) return `<div class="empty-line">${mine ? "아직 예측이 없습니다 (선택)." : "없음"}</div>`;
  return `<table class="mdt"><thead><tr><th>대상</th><th>방향</th><th>재료</th><th>근거</th><th>확신도</th><th>결과</th><th>판정</th>${mine ? "<th></th>" : ""}</tr></thead><tbody>${
    list.map((p) => `<tr><td>${esc(p.target_name)} <span class="muted">${esc(p.stock_code || "")}</span></td><td>${esc(p.direction)}</td><td>${esc(p.material_type || "")}</td>
      <td>${esc(p.reason || "")}</td><td>${p.confidence || ""}</td>
      <td>${p.result_change == null ? "" : `${p.result_change > 0 ? "+" : ""}${Number(p.result_change).toFixed(2)}%`}</td>
      <td class="${p.verdict === "맞음" ? "ok" : p.verdict === "틀림" ? "ng" : ""}">${esc(p.verdict || "채점 전")}</td>
      ${mine ? `<td>${p.verdict ? "" : `<button class="small" data-delpred="${p.id}">×</button>`}</td>` : ""}</tr>`).join("")}</tbody></table>`;
}
function renderNote() {
  const n = noteState.note;
  if (!n) {
    $("#note-user").innerHTML = "";
    $("#note-body").innerHTML = `<div class="empty-line">아직 노트가 없습니다. 평일 16:37에 Claude가 그날 노트를 씁니다.</div>`;
    return;
  }
  const body = n.body_md || "";
  const at = (n) => { const i = body.search(new RegExp(`^##\\s*${n}\\.`, "m")); return i < 0 ? null : i; };
  const part = (from, to) => { const s = at(from); if (s == null) return ""; const e = to != null && at(to) != null ? at(to) : body.length; return body.slice(s, e); };
  const facts = at(2) != null ? body.slice(0, at(2)) : body;
  const claude = part(3, 5);
  const scoring = part(6, 7);
  const mine = noteState.preds.filter((p) => p.predictor === "범식");
  const cl = noteState.preds.filter((p) => p.predictor === "Claude");
  $("#note-body").innerHTML =
    mdToHtml(facts) +
    `<h3>2. 내 해석 (선택 · Claude 분석 보기 전에)</h3>
     <div class="note-form">
       <textarea id="nu-view" rows="3" placeholder="오늘 주도 테마와 그 이유">${esc(n.user_view || "")}</textarea>
       <label>시장 분위기 <select id="nu-mood"><option value="">-</option>${["강", "중", "약"].map((m) => `<option ${n.user_mood === m ? "selected" : ""}>${m}</option>`).join("")}</select></label>
       <button class="small" id="nu-save-view">저장</button>
     </div>` +
    (noteState.showClaude
      ? mdToHtml(claude) + `<h3>5. 내일 예측</h3><h4>Claude</h4>${predRows(cl, false)}`
      : `<div class="reveal"><button id="show-claude">Claude 분석 보기</button><span class="muted"> 내 해석을 먼저 쓰면 Claude 분석과 비교하기 좋습니다 (기준서 2절)</span></div>`) +
    `<h4>범식 (선택)</h4>${predRows(mine, true)}
     <div class="note-form pred-form">
       <input id="np-stock" list="stock-options" placeholder="종목">
       <select id="np-dir"><option>상승</option><option>하락</option></select>
       <input id="np-reason" placeholder="근거 한 줄">
       <select id="np-conf"><option value="1">확신 1</option><option value="2" selected>확신 2</option><option value="3">확신 3</option></select>
       <button class="small" id="np-add">예측 추가</button>
     </div>
     ${mdToHtml(scoring)}
     <h3>7. 오늘의 교훈 (선택)</h3>
     <div class="note-form">
       <textarea id="nu-lesson" rows="2" placeholder="1~3줄">${esc(n.user_lesson || "")}</textarea>
       <button class="small" id="nu-save-lesson">저장</button>
     </div>
     <div class="muted small-text">형식 ${esc(n.format_version)} · ${esc(n.data_missing || "")}</div>`;
}
async function saveNoteUser(fields) {
  await withPass(async () => {
    await api({ action: "note_user", note_date: noteState.date, ...fields });
    toast("저장했습니다");
    await loadNote();
  });
}
function bindNote() {
  $("#note-date").onchange = (e) => { noteState.date = e.target.value; loadNote(); };
  const step = (d) => {
    const i = noteState.dates.indexOf(noteState.date) + d;
    if (i >= 0 && i < noteState.dates.length) { noteState.date = noteState.dates[i]; $("#note-date").value = noteState.date; loadNote(); }
  };
  $("#note-prev").onclick = () => step(1);
  $("#note-next").onclick = () => step(-1);
  $("#note-body").addEventListener("click", async (e) => {
    const t = e.target;
    if (t.id === "show-claude") { noteState.showClaude = true; renderNote(); }
    if (t.id === "nu-save-view") saveNoteUser({ user_view: $("#nu-view").value, user_mood: $("#nu-mood").value || null });
    if (t.id === "nu-save-lesson") saveNoteUser({ user_lesson: $("#nu-lesson").value });
    if (t.id === "np-add") {
      const s = parseStockInput($("#np-stock").value);
      if (!s) { toast("목록에서 종목을 골라 주세요"); return; }
      await withPass(async () => {
        await api({ action: "add_prediction", note_date: noteState.date, target_name: s.name, stock_code: s.stock_code,
          direction: $("#np-dir").value, reason: $("#np-reason").value, confidence: Number($("#np-conf").value) });
        await loadNote();
      });
    }
    if (t.dataset.delpred) {
      await withPass(async () => { await api({ action: "delete_prediction", id: Number(t.dataset.delpred) }); await loadNote(); });
    }
  });
}
bindNote();
document.querySelector('#tabs button[data-tab="note"]').addEventListener("click", async () => {
  if (!noteState.dates.length) { await loadNoteDates(); await loadNote(); }
});
if (state.tab === "note") loadNoteDates().then(loadNote);


// ---------- ③ 신규 진입 기간 추적 ----------
const trk = { rows: [], why: new Set(), mat: new Set(), showDates: 5, loaded: false };
const TRK_COLS = [["r1", "+1일"], ["r5", "+5일"], ["r20", "+20일"], ["r60", "+60일"], ["max_up20", "20일 최고"], ["max_dn20", "20일 최저"]];
const fmtPct = (v) => (v == null ? `<span class="muted">-</span>` : `<span class="${v > 0 ? "up" : v < 0 ? "down" : ""}">${v > 0 ? "+" : ""}${Number(v).toFixed(1)}%</span>`);

async function loadTracking() {
  trk.rows = await sb(`period_tracking?select=*&order=entry_date.desc,entry_change.desc&limit=1000`);
  trk.loaded = true;
  renderTracking();
}
function trkWhyList(r) { return String(r.reason || "").split("·").filter(Boolean); }
function renderTracking() {
  const all = trk.rows;
  const whys = ["거래대금 신규", "거래량 신규", "상한가"];
  const mats = [...new Set(all.map((r) => r.mat_guess || "재료 모름"))].sort();
  const cnt = (f) => all.filter(f).length;
  $("#track-why").innerHTML = `<span class="muted small-text">구분</span> ` +
    `<span class="chip ${trk.why.size ? "" : "on"}" data-why="">전체 ${all.length}</span>` +
    whys.map((w) => `<span class="chip ${trk.why.has(w) ? "on" : ""}" data-why="${w}">${w} ${cnt((r) => trkWhyList(r).includes(w))}</span>`).join("");
  $("#track-mat").innerHTML = `<span class="muted small-text">재료</span> ` +
    `<span class="chip ${trk.mat.size ? "" : "on"}" data-mat="">전체</span>` +
    mats.map((m) => `<span class="chip ${trk.mat.has(m) ? "on" : ""}" data-mat="${esc(m)}">${esc(m)} ${cnt((r) => (r.mat_guess || "재료 모름") === m)}</span>`).join("");

  const rows = all.filter((r) => (!trk.why.size || trkWhyList(r).some((w) => trk.why.has(w))) &&
                                 (!trk.mat.size || trk.mat.has(r.mat_guess || "재료 모름")));
  // 요약: 기간별 건수, 평균, 중앙값, 오른 비율
  const stat = (k) => {
    const v = rows.map((r) => r[k]).filter((x) => x != null).map(Number).sort((a, b) => a - b);
    if (!v.length) return null;
    const avg = v.reduce((a, b) => a + b, 0) / v.length;
    const med = v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
    return { n: v.length, avg, med, win: Math.round((100 * v.filter((x) => x > 0).length) / v.length) };
  };
  const ss = TRK_COLS.map(([k]) => stat(k));
  $("#track-sum").innerHTML = `<table class="mdt"><thead><tr><th>${rows.length}종목</th>${TRK_COLS.map(([, l]) => `<th>${l}</th>`).join("")}</tr></thead><tbody>
    <tr><td>평균</td>${ss.map((x) => `<td>${x ? fmtPct(x.avg) : "-"}</td>`).join("")}</tr>
    <tr><td>중앙값</td>${ss.map((x) => `<td>${x ? fmtPct(x.med) : "-"}</td>`).join("")}</tr>
    <tr><td>오른 비율</td>${ss.map((x, i) => `<td>${x && i < 4 ? x.win + "%" : "-"}</td>`).join("")}</tr>
    <tr><td>표본</td>${ss.map((x) => `<td class="muted">${x ? x.n + "건" : "0건"}</td>`).join("")}</tr></tbody></table>
    <div class="muted small-text">표본이 30건이 안 되는 칸은 우연일 수 있습니다. 20일 최고·최저는 진입 다음 날부터 20거래일 안의 고가·저가 기준.</div>`;

  // 날짜별 목록
  const byDate = {};
  for (const r of rows) (byDate[r.entry_date] ||= []).push(r);
  const ds = Object.keys(byDate).sort().reverse();
  const shown = ds.slice(0, trk.showDates);
  $("#track-list").innerHTML = shown.map((d) => `<h3 class="trk-date">${d.slice(5).replace("-", "/")} 진입 · ${byDate[d].length}종목</h3>
    <table class="mdt"><thead><tr><th>종목</th><th>구분</th><th>재료</th><th>진입일</th><th>거래대금(억)</th>${TRK_COLS.map(([, l]) => `<th>${l}</th>`).join("")}</tr></thead><tbody>
    ${byDate[d].map((r) => `<tr><td>${esc(r.stock_name)}</td><td class="small-text">${esc(r.reason)}</td><td class="small-text">${esc(r.mat_guess || "-")}</td>
      <td>${fmtPct(r.entry_change)}</td><td>${r.entry_value_eok != null ? Number(r.entry_value_eok).toLocaleString() : "-"}</td>
      ${TRK_COLS.map(([k]) => `<td>${fmtPct(r[k])}</td>`).join("")}</tr>`).join("")}</tbody></table>`).join("") +
    (ds.length > trk.showDates ? `<button class="small" id="track-more">이전 날짜 더 보기 (${ds.length - trk.showDates}일)</button>` : "") +
    (!ds.length ? `<div class="empty-line">조건에 맞는 종목이 없습니다.</div>` : "");
}
$("#track-card").addEventListener("click", (e) => {
  const t = e.target;
  if (t.id === "track-reload") { loadTracking(); return; }
  if (t.id === "track-more") { trk.showDates += 10; renderTracking(); return; }
  if (t.dataset.why !== undefined) { const w = t.dataset.why; w ? (trk.why.has(w) ? trk.why.delete(w) : trk.why.add(w)) : trk.why.clear(); renderTracking(); }
  if (t.dataset.mat !== undefined) { const m = t.dataset.mat; m ? (trk.mat.has(m) ? trk.mat.delete(m) : trk.mat.add(m)) : trk.mat.clear(); renderTracking(); }
});
document.querySelector('#tabs button[data-tab="study"]').addEventListener("click", () => { if (!trk.loaded) loadTracking(); });
if (state.tab === "study") loadTracking();
