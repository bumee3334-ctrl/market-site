// 모바일로 옮길 종목 저장 API (Vercel 서버 함수)
// 브라우저는 비밀번호만 보내고, Supabase 비밀키는 이 서버 함수 안에서만 씀
// Vercel 환경 변수: SUPABASE_URL, SUPABASE_SECRET_KEY, PICK_PASSWORD
const crypto = require("crypto");

const URL_ = (process.env.SUPABASE_URL || "").replace(/\/$/, "") + "/rest/v1/";
const KEY = process.env.SUPABASE_SECRET_KEY || "";
const PASS = process.env.PICK_PASSWORD || "";

function same(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function kstToday() {
  return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
}
async function sb(method, path, body, prefer) {
  const headers = { apikey: KEY, "Content-Type": "application/json" };
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(URL_ + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST만 됩니다" });
  if (!PASS || !KEY) return res.status(500).json({ error: "서버 설정(환경 변수)이 비어 있습니다" });
  if (!same(req.headers["x-pick-pass"] || "", PASS)) return res.status(401).json({ error: "비밀번호가 맞지 않습니다" });

  const b = req.body || {};
  try {
    if (b.action === "check") return res.json({ ok: true });

    if (b.action === "add") {
      const code = String(b.stock_code || "").trim();
      if (!/^[0-9A-Z]{6,7}$/.test(code)) return res.status(400).json({ error: "종목코드가 이상합니다" });
      const today = kstToday();
      // 계속 보기로 이어져 온 종목이면 처음 담은 날짜를 이어받음
      const kept = await sb("GET", `picks?select=first_picked_on&stock_code=eq.${code}&keep=is.true&order=first_picked_on.asc&limit=1`);
      const row = {
        stock_code: code,
        stock_name: String(b.stock_name || "").slice(0, 40),
        reason: String(b.reason || "").slice(0, 200),
        source: String(b.source || "").slice(0, 20),
        pick_date: today,
        first_picked_on: kept && kept[0] ? kept[0].first_picked_on : today,
        picked_at: new Date().toISOString(),
      };
      await sb("POST", "picks?on_conflict=pick_date,stock_code", [row], "resolution=merge-duplicates,return=minimal");
      return res.json({ ok: true });
    }

    if (b.action === "update") {
      const id = Number(b.id);
      const f = b.fields || {};
      const patch = {};
      if (typeof f.moved === "boolean") patch.moved = f.moved;
      if (typeof f.keep === "boolean") patch.keep = f.keep;
      if (typeof f.reason === "string") patch.reason = f.reason.slice(0, 200);
      if (!id || !Object.keys(patch).length) return res.status(400).json({ error: "바꿀 내용이 없습니다" });
      await sb("PATCH", `picks?id=eq.${id}`, patch, "return=minimal");
      return res.json({ ok: true });
    }

    if (b.action === "delete") {
      const id = Number(b.id);
      if (!id) return res.status(400).json({ error: "id가 없습니다" });
      await sb("DELETE", `picks?id=eq.${id}`, null, "return=minimal");
      return res.json({ ok: true });
    }

    if (b.action === "hide_news") {
      const id = Number(b.id);
      if (!id) return res.status(400).json({ error: "id가 없습니다" });
      await sb("PATCH", `news_picks?id=eq.${id}`, { hidden: b.hidden !== false }, "return=minimal");
      return res.json({ ok: true });
    }

    if (b.action === "note_user") {
      const d = String(b.note_date || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return res.status(400).json({ error: "날짜가 이상합니다" });
      const patch = { updated_at: new Date().toISOString() };
      if (typeof b.user_view === "string") patch.user_view = b.user_view.slice(0, 2000);
      if (b.user_mood === null || ["강", "중", "약"].includes(b.user_mood)) patch.user_mood = b.user_mood;
      if (typeof b.user_lesson === "string") patch.user_lesson = b.user_lesson.slice(0, 1000);
      await sb("PATCH", `notes?note_date=eq.${d}`, patch, "return=minimal");
      return res.json({ ok: true });
    }

    if (b.action === "add_prediction") {
      const d = String(b.note_date || "");
      const code = String(b.stock_code || "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^[0-9A-Z]{6,7}$/.test(code)) return res.status(400).json({ error: "날짜나 종목이 이상합니다" });
      if (!["상승", "하락"].includes(b.direction)) return res.status(400).json({ error: "방향은 상승/하락" });
      await sb("POST", "predictions", [{
        note_date: d, predictor: "범식", target_type: "종목", target_name: String(b.target_name || code).slice(0, 40),
        stock_code: code, direction: b.direction, reason: String(b.reason || "").slice(0, 200),
        confidence: [1, 2, 3].includes(b.confidence) ? b.confidence : 2,
      }], "return=minimal");
      return res.json({ ok: true });
    }

    if (b.action === "delete_prediction") {
      const id = Number(b.id);
      if (!id) return res.status(400).json({ error: "id가 없습니다" });
      await sb("DELETE", `predictions?id=eq.${id}&predictor=eq.%EB%B2%94%EC%8B%9D&verdict=is.null`, null, "return=minimal");
      return res.json({ ok: true });
    }

    return res.status(400).json({ error: "모르는 요청입니다" });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
