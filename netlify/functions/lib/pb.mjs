// Playbook tự động: quét kênh YouTube, học video mới bằng Gemini, báo qua Telegram, tóm tắt hằng ngày.
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

export const BASE = () => process.env.PB_BASE_URL || "https://creativestr.netlify.app";
export const pbStore = () => getStore({ name: "playbook", consistency: "strong" });
const S = (v, n) => String(v == null ? "" : v).slice(0, n);
export const esc = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const uid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const unent = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

export const STAGES = { nghien_cuu: "Hiểu khách và thị trường", chien_luoc: "Chọn angle, persona, tầng nhận thức", san_xuat: "Làm concept, hook, format", test: "Test và đọc số", scale: "Nhân winner và scale", chan_doan: "Chẩn đoán và vòng phản hồi", nen: "Nền tảng: Andromeda và cách Meta phân phối", offer: "Offer và landing page" };

async function readAll(pb, prefix) {
  const { blobs } = await pb.list({ prefix });
  return (await Promise.all(blobs.map((x) => pb.get(x.key, { type: "json" })))).filter(Boolean);
}

// ---------- Telegram ----------
const tok = () => process.env.TELEGRAM_BOT_TOKEN || "";
export const tgSecret = () => crypto.createHash("sha256").update("pbtg:" + tok()).digest("hex").slice(0, 32);
export async function tg(method, body) {
  if (!tok()) return { ok: false, description: "Chưa cài biến TELEGRAM_BOT_TOKEN trên Netlify" };
  try {
    const r = await fetch("https://api.telegram.org/bot" + tok() + "/" + method, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
    return await r.json();
  } catch (e) { return { ok: false, description: e.message }; }
}
export async function chatId() {
  if (process.env.TELEGRAM_CHAT_ID) return process.env.TELEGRAM_CHAT_ID;
  const c = await pbStore().get("tg/chat", { type: "json" });
  return c && c.id ? String(c.id) : "";
}
// Nhóm riêng cho tin hằng ngày (sáng/tối). Chưa đăng ký thì gửi về chat chính như cũ.
const GREET = "👋 <b>CHÀO SẾP BUN</b>\n\n";
export async function dailyChatId() {
  try { const c = await pbStore().get("tg/dailychat", { type: "json" }); if (c && c.id) return String(c.id); } catch {}
  return "";
}
export async function sendDaily(text, buttons) {
  const d = await dailyChatId();
  return sendTg(text, buttons, d || undefined);
}
export async function sendTg(text, buttons, toChat) {
  const id = toChat || await chatId();
  if (!id) return { ok: false, description: "Chưa kết nối Telegram (chưa có cuộc trò chuyện nào được liên kết)" };
  const body = { chat_id: id, text: S(text, 3900), parse_mode: "HTML", disable_web_page_preview: true };
  if (buttons) body.reply_markup = { inline_keyboard: buttons };
  return tg("sendMessage", body);
}

// ---------- Gemini ----------
const MODELS = () => [process.env.GEMINI_PB_MODEL || "gemini-3-flash-preview", "gemini-3.1-flash-lite", "gemini-3.6-flash", "gemini-3.5-flash"];
export async function gemini(parts, opt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("Chưa có biến GEMINI_API_KEY trên Netlify");
  let last = "";
  for (const m of MODELS()) {
    try {
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + m + ":generateContent?key=" + key, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: opt && opt.json ? { responseMimeType: "application/json", temperature: 0.3 } : { temperature: 0.5 } }),
      });
      const j = await r.json();
      if (!r.ok) { last = m + ": " + ((j.error && j.error.message) || r.status); continue; }
      const txt = ((((j.candidates || [])[0] || {}).content || {}).parts || []).map((p) => p.text || "").join("");
      if (txt) return { text: txt, model: m };
      last = m + ": trả về rỗng";
    } catch (e) { last = m + ": " + e.message; }
  }
  throw new Error("Gemini lỗi (" + last.slice(0, 200) + ")");
}
// ---------- Firecrawl: lấy phụ đề YouTube ----------
const mmss = (ms) => { const t = Math.floor(ms / 1000), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(sec).padStart(2, "0"); };
function stampText(segs) {
  const out = []; let cur = "", t0 = 0;
  for (const g of segs) {
    if (!cur) t0 = g.start_ms || 0;
    cur += " " + String(g.text || "").replace(/\s+/g, " ").trim();
    if ((g.start_ms || 0) - t0 >= 30000) { out.push("[" + mmss(t0) + "] " + cur.trim()); cur = ""; }
  }
  if (cur.trim()) out.push("[" + mmss(t0) + "] " + cur.trim());
  return out.join("\n");
}
export async function fcTranscript(id) {
  const key = process.env.FIRECRAWL_API_KEY;
  if (!key) return { ok: false, why: "Chưa có FIRECRAWL_API_KEY" };
  try {
    const r = await fetch("https://api.firecrawl.dev/v2/scrape", {
      method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ alexandria: { provider: "youtube-com", capability: "videos/video_transcript", options: { video_id: id } } }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.success === false) return { ok: false, why: S((j.error && (j.error.message || j.error)) || j.message || "HTTP " + r.status, 200) };
    const a = (((j.data || {}).alexandria) || [])[0] || {};
    if (a.error) return { ok: false, why: S(a.error.message || a.error.code || JSON.stringify(a.error), 200) };
    const d = a.data || {};
    const segs = Array.isArray(d.segments) ? d.segments : [];
    if (!d.has_transcript || !segs.length) return { ok: false, why: "Video không có phụ đề" };
    const last = segs[segs.length - 1];
    return { ok: true, lang: d.language_code || "", kind: d.kind || "", title: d.title || "", text: stampText(segs), chars: S(d.full_text, 1e7).length, durMs: (last.start_ms || 0) + (last.duration_ms || 0) };
  } catch (e) { return { ok: false, why: S(e.message, 200) }; }
}
// tài khoản Claude API hết tiền: nhắn Telegram ngay (tối đa 1 tin / 12 giờ) để không bị hỏng âm thầm
export async function warnCredit(why) {
  if (!/credit balance|billing/i.test(why)) return;
  try {
    const st = pbStore(), a = (await st.get("alert/claude_credit", { type: "json" })) || {};
    if (Date.now() - (a.at || 0) > 12 * 3600000) {
      await st.setJSON("alert/claude_credit", { at: Date.now() });
      await sendTg("⚠️ <b>Tài khoản Claude API đã hết tiền</b>: Playbook không phân tích video, không chấm kênh mới, không cập nhật hệ thống được.\nVào console.anthropic.com → Settings → Billing để nạp thêm (nên bật Auto-reload).");
    }
  } catch (_) { /* không chặn */ }
}
async function claudeCall(prompt, maxTokens) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { ok: false, why: "Chưa có ANTHROPIC_API_KEY" };
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      // model mới có suy nghĩ trước khi trả lời, phần suy nghĩ tính vào max_tokens: để trần rộng (chỉ trả tiền phần thật sự viết ra),
      // tránh lỗi "trả lời quá dài, bị cắt giữa chừng" khi soạn quy trình / hệ thống (gặp 18/11/2026 với giai đoạn san_xuat)
      body: JSON.stringify({ model: process.env.CLAUDE_MODEL || "claude-sonnet-5-5", max_tokens: Math.min(64000, Math.max(32000, maxTokens * 2)), messages: [{ role: "user", content: prompt }] }),
    });
    const j = await r.json();
    if (!r.ok) {
      const why = ((j.error && j.error.message) || "HTTP " + r.status).slice(0, 200);
      await warnCredit(why);
      return { ok: false, why };
    }
    const txt = (j.content || []).map((c) => c.text || "").join("");
    if (j.stop_reason === "max_tokens") return { ok: false, why: "Claude trả lời quá dài, bị cắt giữa chừng" };
    const i = txt.indexOf("{");
    return { ok: true, data: parseJson(i >= 0 ? txt.slice(i) : txt) };
  } catch (e) { return { ok: false, why: S(e.message, 200) }; }
}
// Claude đọc phụ đề gốc và viết bản phân tích sâu theo khung của Playbook
export async function claudeDeep(v, tr) {
  const prompt = "Bạn là chuyên gia quảng cáo Meta, đang viết bản phân tích sâu một video cho Playbook của thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp). Chỉ dựa vào PHỤ ĐỀ GỐC bên dưới (phụ đề tự sinh có thể sai thuật ngữ, hãy hiểu theo ngữ cảnh). Không thêm kiến thức ngoài video, không bịa số liệu. Viết tiếng Việt, cụ thể, có mốc thời gian dạng (mm:ss) khi nêu ý.\n" +
    "Trả về JSON đúng dạng: {\"tom_tat\":\"4-6 câu: luận điểm chính, video dạy gì\",\"giai_doan\":\"một trong nghien_cuu|chien_luoc|san_xuat|test|scale|chan_doan|nen|offer\",\"giai_doan_phu\":[\"tối đa 3 giai đoạn khác\"],\"cau_truc\":[{\"phan\":\"tên phần (mm:ss-mm:ss)\",\"noi_dung\":\"2-4 câu nói phần này làm gì\"}],\"bai_hoc\":[{\"y\":\"ý ngắn\",\"giai_thich\":\"giải thích\",\"vi_du\":\"ví dụ trong video\"}],\"thuat_ngu\":[{\"ten\":\"\",\"nghia\":\"\"}],\"sai_lam\":[\"sai lầm người nói cảnh báo\"],\"ap_dung\":[\"việc cụ thể làm được cho LIGHTSOUL\"],\"nguoi_noi_ban_gi\":\"người nói bán gì, thiên kiến gì\",\"danh_gia\":\"đánh giá độ đáng tin và độ hợp với LIGHTSOUL, 2-3 câu\"}\n" +
    "Số lượng: cau_truc 5-10 phần, bai_hoc 5-8, thuat_ngu 3-6, sai_lam 3-6, ap_dung 4-7.\n\nVideo: " + S(v.title, 200) + " (" + S(v.channel, 80) + ")\nPHỤ ĐỀ GỐC (có mốc thời gian):\n" + S(tr.text, 180000);
  return claudeCall(prompt, 20000);
}

// Claude đọc PHỤ ĐỀ GỐC 1 lần: viết phân tích sâu VÀ rút các ý kiến thức để duyệt (thay cho Gemini rút ý + Claude sửa).
// Đo trên 40 video (18/11/2026): Gemini 3,5 ý/video và 83% ý phải sửa; Claude phân tích sâu 6,7 bài học + 4,4 việc áp dụng/video.
export async function claudeLearn(v, tr, existing) {
  const prompt = "Bạn là chuyên gia quảng cáo Meta và TikTok Shop, đang học một video cho Playbook của thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp; bán ở Việt Nam qua Facebook, Shopee và sắp TikTok Shop). Chỉ dựa vào PHỤ ĐỀ GỐC bên dưới (phụ đề tự sinh có thể sai thuật ngữ, hãy hiểu theo ngữ cảnh). Không thêm kiến thức ngoài video, không bịa số liệu, không biến trường hợp riêng của người nói thành quy tắc chung, không nói tuyệt đối hơn người nói. Viết tiếng Việt, cụ thể, có mốc thời gian (mm:ss) khi nêu ý.\n" +
    "Làm 2 phần trong cùng một JSON:\n" +
    "A. Phân tích sâu cả video: tom_tat, giai_doan, giai_doan_phu, cau_truc, bai_hoc, thuat_ngu, sai_lam, ap_dung, nguoi_noi_ban_gi, danh_gia.\n" +
    "B. items: các ý kiến thức ÁP DỤNG ĐƯỢC để chủ shop duyệt (về creative, hook, angle, format, offer, test, scale, đo lường, TikTok Shop/creator/affiliate). Mỗi ý BẮT BUỘC có 'trich' là câu nói sát nguyên văn trong phụ đề và 'moc' là mốc (mm:ss); không tìm được câu làm bằng chứng thì KHÔNG đưa ý đó vào. Bỏ: quảng cáo khoá học/dịch vụ của người nói, chuyện phiếm, ý chỉ đúng cho mùa vụ (vd. Black Friday) trừ khi rút được nguyên tắc dùng quanh năm, khoe số tiền chi/doanh thu không kèm cách làm, mẹo vùng xám (trang giả, lách chính sách). Ý trùng với mục đã có bên dưới thì vẫn ghi nhưng điền duplicateOf.\n" +
    "Trả về JSON đúng dạng: {\"tom_tat\":\"4-6 câu: luận điểm chính, video dạy gì\",\"giai_doan\":\"một trong nghien_cuu|chien_luoc|san_xuat|test|scale|chan_doan|nen|offer\",\"giai_doan_phu\":[\"tối đa 3 giai đoạn khác\"],\"cau_truc\":[{\"phan\":\"tên phần (mm:ss-mm:ss)\",\"noi_dung\":\"2-4 câu\"}],\"bai_hoc\":[{\"y\":\"ý ngắn\",\"giai_thich\":\"giải thích\",\"vi_du\":\"ví dụ trong video\"}],\"thuat_ngu\":[{\"ten\":\"\",\"nghia\":\"\"}],\"sai_lam\":[\"sai lầm người nói cảnh báo\"],\"ap_dung\":[\"việc cụ thể làm được cho LIGHTSOUL\"],\"nguoi_noi_ban_gi\":\"người nói bán gì, thiên kiến gì\",\"danh_gia\":\"độ đáng tin và độ hợp với LIGHTSOUL, 2-3 câu\"," +
    "\"items\":[{\"topic\":\"kỹ năng 2-4 chữ\",\"title\":\"tên ý một dòng\",\"summary\":\"giải thích 2-3 câu, đúng mức độ người nói\",\"points\":[\"ý chính\"],\"applyForLightsoul\":\"cách dùng cụ thể cho Đèn Mây Xoay/Spacelamp, không bịa số, không hứa hiệu quả sức khoẻ\",\"stage\":\"một trong nghien_cuu|chien_luoc|san_xuat|test|scale|chan_doan|nen|offer\",\"trich\":\"câu sát nguyên văn trong phụ đề\",\"moc\":\"mm:ss\",\"duplicateOf\":\"tiêu đề mục đã có nếu trùng ý, nếu không thì chuỗi rỗng\"}]}\n" +
    "Số lượng: cau_truc 5-10 phần, bai_hoc 5-8, thuat_ngu 3-6, sai_lam 3-6, ap_dung 4-7, items 3-8 (chỉ ý có giá trị thật).\n\nCác mục ĐÃ CÓ trong Playbook (để điền duplicateOf):\n" + (existing || "(chưa có)") +
    "\n\nVideo: " + S(v.title, 200) + " (" + S(v.channel, 80) + ")\nPHỤ ĐỀ GỐC (có mốc thời gian):\n" + S(tr.text, 180000);
  return claudeCall(prompt, 28000);
}

// ---------- Claude kiểm lại bản Gemini viết ----------
export async function claudeReview(src, tomTat, items, tr) {
  const prompt = (tr && tr.ok ? "Bạn là biên tập viên kiểm bài cho Playbook quảng cáo Meta của thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp). Một AI khác (Gemini) đã đọc PHỤ ĐỀ GỐC của video và viết các mục kiến thức dưới đây. Bạn có chính phụ đề gốc ở cuối, hãy ĐỐI CHIẾU từng mục với phụ đề (phụ đề tự sinh có thể sai thuật ngữ): ý có thật sự được nói không, số liệu và tên riêng có trong phụ đề không, 'trich' có đúng nguyên văn không, 'applyForLightsoul' có bám ý video không. Sửa cho đúng phụ đề; nếu ý không có trong phụ đề thì verdict nghi_ngo và nói rõ. Ghi mốc thời gian (mm:ss) của đoạn làm bằng chứng vào note.\n" : "") + (tr && tr.ok ? "" : "Bạn là biên tập viên kiểm bài cho Playbook quảng cáo Meta của thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp). Một AI khác (Gemini) đã xem video và viết các mục kiến thức dưới đây. Bạn KHÔNG xem được video, chỉ kiểm tính nhất quán và chất lượng. Với mỗi mục: (1) so 'trich' (trích dẫn/diễn đạt lại từ video) với phần tóm tắt, có mục nào khẳng định vượt quá điều trích dẫn cho thấy không; (2) loại số liệu, tên riêng, mốc cụ thể không có trong trích dẫn; (3) sửa chỗ mơ hồ, chung chung; (4) 'applyForLightsoul' phải cụ thể cho LIGHTSOUL, nếu bịa thì viết lại thận trọng; (5) giữ nguyên nếu đã tốt. Không thêm kiến thức ngoài video.\n") +
    "Trả về JSON đúng dạng {\"items\":[{\"i\":0,\"verdict\":\"ok|sua|nghi_ngo\",\"note\":\"1 câu tiếng Việt nói đã sửa gì hoặc nghi ngờ gì\",\"title\":\"\",\"summary\":\"\",\"points\":[],\"applyForLightsoul\":\"\"}]}. Với verdict ok để trống các trường sửa. Với sua chỉ điền CÁC TRƯỜNG CẦN SỬA (trường nào đúng rồi thì để chuỗi rỗng hoặc mảng rỗng, đừng chép lại), note tối đa 25 từ. Với nghi_ngo giữ bản gốc và ghi lý do trong note.\n\nVideo: " + S(src.title, 200) + " (" + S(src.channel, 80) + ")\nTóm tắt Gemini: " + S(tomTat, 500) + "\nCác mục:\n" + JSON.stringify(items.map((x, i) => ({ i, title: x.title, summary: x.summary, points: x.points, applyForLightsoul: x.applyForLightsoul, trich: x.trich || "" }))) + (tr && tr.ok ? "\n\nPHỤ ĐỀ GỐC (có mốc thời gian):\n" + S(tr.text, 180000) : "");
  const c = await claudeCall(prompt, 14000);
  if (!c.ok) return c;
  return { ok: true, items: Array.isArray(c.data.items) ? c.data.items : [] };
}
// Kiểm lại các mục chưa được Claude kiểm (lỗi lần trước): gom theo video, mỗi lần 3 mục để JSON ngắn, không bị cắt
export async function rereviewItems() {
  const pb = pbStore();
  const items = (await readAll(pb, "item/")).filter((i) => ["new", "approved"].includes(i.status) && i.review && i.review.verdict === "chua_kiem");
  const byVid = {};
  for (const i of items) { const m = /[?&]v=([\w-]{6,20})/.exec(String((i.source && i.source.url) || "")); if (m) (byVid[m[1]] = byVid[m[1]] || []).push(i); }
  let fixed = 0, failed = 0, changed = 0; const errs = [];
  for (const [vid, list] of Object.entries(byVid)) {
    const tr = await fcTranscript(vid);
    for (let k = 0; k < list.length; k += 3) {
      const part = list.slice(k, k + 3);
      const src = part[0].source || {};
      const rv = await claudeReview(src, "", part.map((it) => ({ title: it.title, summary: it.summary, points: it.points || [], applyForLightsoul: it.applyForLightsoul || "", trich: it.trich || "" })), tr);
      if (!rv.ok) { failed += part.length; errs.push(S(rv.why, 120)); continue; }
      for (let j = 0; j < part.length; j++) {
        const it = part[j], r = (rv.items || []).find((x) => Number(x.i) === j);
        if (!r) { failed++; continue; }
        if (r.verdict === "sua") {
          if (r.title) it.title = S(r.title, 160);
          if (r.summary) it.summary = S(r.summary, 1200);
          if (Array.isArray(r.points) && r.points.length) it.points = r.points.slice(0, 8).map((p) => S(p, 400));
          if (r.applyForLightsoul) it.applyForLightsoul = S(r.applyForLightsoul, 600);
          changed++;
        }
        it.review = { by: "Claude", verdict: ["ok", "sua", "nghi_ngo"].includes(r.verdict) ? r.verdict : "ok", note: S(r.note, 300), at: Date.now(), basis: tr.ok ? "phụ đề gốc" : "không có phụ đề" };
        await pb.setJSON("item/" + it.id, it);
        fixed++;
      }
    }
  }
  const out = { total: items.length, fixed, changed, failed, errors: errs.slice(0, 3) };
  await pb.setJSON("sys/lastrereview", Object.assign({ at: Date.now() }, out));
  return out;
}
const parseJson = (t) => { const s = String(t).replace(/^```(?:json)?/i, "").replace(/```\s*$/, "").trim(); return JSON.parse(s); };

// ---------- RSS YouTube ----------
async function resolveFeed(src, pb) {
  const u = String(src.url || "");
  const pl = /[?&]list=([A-Za-z0-9_-]+)/.exec(u);
  if (pl) return "https://www.youtube.com/feeds/videos.xml?playlist_id=" + pl[1];
  const ch = /\/channel\/(UC[\w-]{20,})/.exec(u);
  if (ch) return "https://www.youtube.com/feeds/videos.xml?channel_id=" + ch[1];
  // cidv=2: mã kênh đã tìm theo cách đúng. Mã cũ (tìm theo cách cũ) được dò lại 1 lần, vì cách cũ có thể lấy nhầm kênh khác
  // (vd. @bluesensedigital ra "Blue Sense Highlights", @FraserCottrell ra "Fraggell Productions")
  if (src.channelId && src.cidv === 2) return "https://www.youtube.com/feeds/videos.xml?channel_id=" + src.channelId;
  let h = "";
  try { const r = await fetch(u.split("?")[0], { headers: { "User-Agent": "Mozilla/5.0", "Accept-Language": "en-US,en;q=0.9" } }); h = await r.text(); } catch (_) { h = ""; }
  // ưu tiên mã của CHÍNH kênh (externalId, link canonical): "channelId" đầu tiên trên trang có thể là kênh khác được nhắc tới
  const c = /"externalId":"(UC[\w-]{20,})"/.exec(h) || /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{20,})"/.exec(h) || /"channelId":"(UC[\w-]{20,})"/.exec(h) || /channel\/(UC[\w-]{20,})/.exec(h);
  if (!c) {
    if (src.channelId) return "https://www.youtube.com/feeds/videos.xml?channel_id=" + src.channelId; // trang kênh lỗi: tạm dùng mã cũ, lần sau dò lại
    throw new Error("Không đọc được mã kênh từ link (thử dán link dạng youtube.com/channel/UC...)");
  }
  src.channelId = c[1]; src.cidv = 2;
  if (src.id) await pb.setJSON("source/" + src.id, src);
  return "https://www.youtube.com/feeds/videos.xml?channel_id=" + c[1];
}
function parseFeed(xml) {
  const out = [];
  for (const e of String(xml).split("<entry>").slice(1)) {
    const id = /<yt:videoId>([^<]+)/.exec(e), title = /<title>([^<]*)/.exec(e), pub = /<published>([^<]+)/.exec(e), au = /<author>\s*<name>([^<]*)/.exec(e);
    if (id) out.push({ id: id[1], title: unent(title && title[1]), published: pub ? pub[1] : "", channel: unent(au && au[1]) });
  }
  return out;
}
// Đường dự phòng khi RSS lỗi: đọc trang "Videos" của kênh (YouTube có 2 kiểu trang: videoRenderer cũ, lockupViewModel mới)
const YTH = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36", "Accept-Language": "en-US,en;q=0.9", Cookie: "CONSENT=YES+1; SOCS=CAI" };
async function scrapeVideos(cid) {
  const r = await fetch("https://www.youtube.com/channel/" + cid + "/videos?hl=en", { headers: YTH });
  if (!r.ok) throw new Error("trang kênh trả về " + r.status);
  const h = await r.text();
  const out = [], seenId = new Set(), dec = (s) => unent(String(s || "").replace(/\\u0026/g, "&").replace(/\\"/g, '"'));
  const U = { second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };
  const when = (c) => { const m = /(\d+) (second|minute|hour|day|week|month|year)s? ago/.exec(c); return m ? new Date(Date.now() - Number(m[1]) * U[m[2]] * 1000).toISOString() : ""; };
  for (const chunk of h.split('"videoRenderer":{').slice(1)) {
    const c = chunk.slice(0, 6000), id = /"videoId":"([\w-]{11})"/.exec(c);
    if (!id || seenId.has(id[1])) continue;
    const t = /"title":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"/.exec(c) || /"title":\{"simpleText":"((?:[^"\\]|\\.)*)"/.exec(c);
    seenId.add(id[1]); out.push({ id: id[1], title: dec(t && t[1]), published: when(c), channel: "" });
  }
  for (const chunk of h.split('"lockupViewModel":{').slice(1)) {
    const c = chunk.slice(0, 12000), id = /"contentId":"([\w-]{11})"/.exec(c);
    if (!id || seenId.has(id[1])) continue;
    const t = /"lockupMetadataViewModel":\{"title":\{"content":"((?:[^"\\]|\\.)*)"/.exec(c);
    seenId.add(id[1]); out.push({ id: id[1], title: dec(t && t[1]), published: when(c), channel: "" });
  }
  return out;
}
// Lấy video của 1 nguồn: RSS kênh (thử 3 lần) -> RSS danh sách "Uploads" của kênh (thử 3 lần) -> trang Videos của kênh.
// YouTube thỉnh thoảng trả 404/500 cho RSS cả ngày (16/11/2026 cả 8 kênh lỗi), nên không bỏ cuộc sau 1 lần.
async function fetchVideos(src, pb, fast) {
  const feed = await resolveFeed(src, pb);
  const cid = (/channel_id=(UC[\w-]+)/.exec(feed) || [])[1] || src.channelId || "";
  const urls = [feed]; if (cid) urls.push("https://www.youtube.com/feeds/videos.xml?playlist_id=UU" + cid.slice(2));
  let last = "";
  for (const u of urls) {
    for (let a = 0; a < (fast ? 1 : 3); a++) {
      try { const r = await fetch(u, { headers: YTH }); if (r.ok) return parseFeed(await r.text()); last = "RSS trả về " + r.status; } catch (e) { last = "RSS lỗi " + e.message; }
      if (!fast) await new Promise((ok) => setTimeout(ok, 2000 * (a + 1)));
    }
  }
  if (cid) { try { const v = await scrapeVideos(cid); if (v.length) return v; last += "; trang kênh không có video"; } catch (e) { last += "; " + e.message; } }
  throw new Error(last || "không đọc được video");
}

// ---------- quét nguồn, chuyển video mới sang hàm học nền ----------
export async function scanSources(opt) {
  const o = opt || {};
  const pb = pbStore();
  const sources = (await readAll(pb, "source/")).filter((s) => s.active !== false);
  const seen = new Set((await pb.get("seen", { type: "json" })) || []);
  const queue = (await pb.get("tg/queue", { type: "json" })) || {};
  const cutoff = Date.now() - 90 * 864e5; // học cả video cũ trong 3 tháng gần nhất (mỗi lần tối đa 5 video, mới nhất trước)
  const found = [], errors = [], groups = [];
  const PER_CH = 8; // mỗi kênh chỉ lấy tối đa 8 video gần nhất trong 3 tháng (kênh có 20-30 video cũng chỉ xét 8 cái mới nhất)
  for (const s of sources) {
    try {
      const vids = [];
      for (const v of await fetchVideos(s, pb, !!o.fast)) {
        if (seen.has(v.id) || (queue[v.id] || 0) >= 2) continue;
        const t = Date.parse(v.published || "");
        if (t && t < cutoff) continue;
        vids.push(Object.assign({ source: s.name }, v));
      }
      vids.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
      const keep = vids.slice(0, PER_CH);
      found.push(...keep);
      if (keep.length) groups.push({ s, vids: keep, isNew: Date.now() - (s.createdAt || 0) < 30 * 864e5 });
    } catch (e) { errors.push((s.name || s.url) + ": " + e.message); }
  }
  found.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
  // Chọn ~5 video/tuần: kênh bạn mới thêm (trong 30 ngày) được tối đa 2 chỗ, còn lại ưu tiên kênh cũ; mỗi kênh lần lượt một video, mới nhất trước
  const want = Math.max(1, Math.min(o.max || 5, 10));
  const pick = [], taken = new Set();
  const rr = (gs, n) => {
    let moved = true;
    while (n > 0 && moved) {
      moved = false;
      for (const g of gs) {
        if (n <= 0) break;
        const v = g.vids.find((x) => !taken.has(x.id));
        if (v) { taken.add(v.id); pick.push(v); n--; moved = true; }
      }
    }
  };
  const gNew = groups.filter((g) => g.isNew), gOld = groups.filter((g) => !g.isNew);
  const off = Math.floor(Date.now() / 6048e5);
  const rot = (a) => (a.length ? a.slice(off % a.length).concat(a.slice(0, off % a.length)) : a);
  rr(rot(gNew), Math.min(2, want));
  rr(rot(gOld), want - pick.length);
  rr(rot(gNew), want - pick.length);
  rr(rot(gOld), want - pick.length);
  if (o.sched) for (const v of pick) v.sched = true;
  let triggered = false;
  if (pick.length && !o.dry) {
    for (const v of pick) queue[v.id] = (queue[v.id] || 0) + 1;
    await pb.setJSON("tg/queue", queue);
    try {
      const url = (process.env.URL || BASE()) + "/.netlify/functions/pb-learn-background";
      // mỗi video một hàm nền riêng (mỗi hàm có tối đa 15 phút), chạy song song
      const rs = await Promise.all(pick.map((v) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ videos: [v] }) }).catch((e) => ({ ok: false, status: e.message }))));
      triggered = rs.every((r) => r.status === 202 || r.ok);
      if (!triggered) errors.push("Không gọi được hàm học nền (mã " + rs.filter((r) => !(r.status === 202 || r.ok)).map((r) => r.status).join(",") + ")");
    } catch (e) { errors.push("Không gọi được hàm học nền: " + e.message); }
  }
  // quét hỏng (YouTube lỗi phần lớn kênh, không lấy được video nào): sáng hôm sau pb-daily tự quét lại, tối đa 3 lần trong tuần
  const prevScan = o.retry ? (await pb.get("tg/lastscan", { type: "json" })) || {} : {};
  const failed = !!o.sched && found.length === 0 && sources.length > 0 && errors.length >= Math.ceil(sources.length / 2);
  const retry = Number(o.retry) || 0;
  await pb.setJSON("tg/lastscan", { at: Date.now(), firstAt: o.retry ? prevScan.firstAt || prevScan.at || Date.now() : Date.now(), sched: !!o.sched, retry, failed, sources: sources.length, found: found.length, picked: pick.length, errors: errors.slice(0, 8) });
  if (!o.quiet) {
    const head = pick.length && o.sched
      ? "🔎 <b>Tuần này học " + pick.length + " video</b> (quét " + sources.length + " nguồn, mỗi kênh xét tối đa " + PER_CH + " video gần nhất; còn " + Math.max(0, found.length - pick.length) + " video để các tuần sau):\n" + pick.map((v) => "• " + esc(v.title) + " <i>(" + esc(v.channel || v.source) + ")</i>").join("\n") + "\n\nClaude đang phân tích sẵn. Mỗi sáng 8:30 tôi gửi bản phân tích của 1 video (bắt đầu từ sáng mai nếu hôm nay chưa xong), mỗi tối 20:00 gửi kiến thức của 1 giai đoạn. Chủ nhật bạn duyệt."
      : pick.length
      ? "🔎 <b>Quét kênh hằng tuần</b>: " + found.length + " video mới trên " + sources.length + " nguồn. Đang học " + pick.length + " video" + (found.length > pick.length ? " (còn " + (found.length - pick.length) + " video để tuần sau)" : "") + ":\n" + pick.map((v) => "• " + esc(v.title) + " <i>(" + esc(v.channel || v.source) + ")</i>").join("\n") + "\nKiến thức mới học xong sẽ gửi về đây để bạn duyệt."
      : failed
      ? "⚠️ <b>Quét kênh hằng tuần chưa được</b>" + (retry ? " (lần quét lại " + retry + "/3)" : "") + ": YouTube đang lỗi, không đọc được video của " + errors.length + "/" + sources.length + " kênh." + (retry < 3 ? " Sáng mai 8:30 tôi tự quét lại." : " Đã thử lại 3 lần, tuần sau quét tiếp.")
      : "🔎 Quét kênh hằng tuần: không có video mới trên " + sources.length + " nguồn.";
    await sendTg(head + (errors.length ? "\n\n⚠️ Lỗi:\n" + errors.map((e) => "• " + esc(e)).join("\n") : ""));
  }
  return { sources: sources.length, found: found.length, picked: pick.map((v) => ({ id: v.id, title: v.title })), triggered, errors };
}

// ---------- học video bằng Gemini (chạy trong hàm nền) ----------
// ---------- kiểm chứng bằng số lần xuất hiện ----------
// Một ý được coi là ĐÚNG khi xuất hiện ở ≥3 video của ≥3 kênh/người khác nhau; 2 kênh = đang củng cố; 1 = một nguồn
const normCh = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
export function evidenceLevel(it) {
  const ev = Array.isArray(it && it.evidence) ? it.evidence : [];
  const vids = new Set(ev.map((e) => e.url).filter(Boolean)).size;
  const chans = new Set(ev.map((e) => normCh(e.channel)).filter(Boolean)).size;
  const level = chans >= 3 && vids >= 3 ? "kiem_chung" : chans >= 2 ? "cung_co" : "mot_nguon";
  return { level, vids, chans };
}
function normTitle(s) { return String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); }
function findOrig(items, title) {
  const t = normTitle(title);
  if (!t) return null;
  let o = items.find((i) => normTitle(i.title) === t) || items.find((i) => normTitle(i.title).includes(t) || t.includes(normTitle(i.title)) && normTitle(i.title).length > 12);
  const hop = new Set();
  while (o && o.status === "duplicate" && o.dupOf && !hop.has(o.id)) { hop.add(o.id); const n = items.find((i) => i.id === o.dupOf); if (!n) break; o = n; }
  return o && o.status !== "duplicate" ? o : null;
}
async function addEvidence(pb, orig, ev) {
  const fresh = (await pb.get("item/" + orig.id, { type: "json" })) || orig;
  fresh.evidence = Array.isArray(fresh.evidence) && fresh.evidence.length ? fresh.evidence : (fresh.source && fresh.source.url ? [{ url: fresh.source.url, title: fresh.source.title, channel: fresh.source.channel, date: fresh.source.date, trich: fresh.trich || "", at: fresh.createdAt || 0 }] : []);
  if (!ev.url || fresh.evidence.some((e) => e.url === ev.url)) return { item: fresh, justConfirmed: false };
  const before = evidenceLevel(fresh).level;
  fresh.evidence.push(ev);
  const after = evidenceLevel(fresh);
  fresh.verified = { level: after.level, vids: after.vids, chans: after.chans, at: Date.now() };
  await pb.setJSON("item/" + fresh.id, fresh);
  orig.evidence = fresh.evidence; orig.verified = fresh.verified;
  return { item: fresh, justConfirmed: before !== "kiem_chung" && after.level === "kiem_chung" };
}
// Gắn lại bằng chứng cho các mục trùng đã có sẵn (chạy một lần / khi cần)
export async function backfillEvidence() {
  const pb = pbStore();
  const items = (await readAll(pb, "item/")).filter((i) => ["new", "approved", "duplicate"].includes(i.status));
  let linked = 0; const confirmed = [];
  for (const d of items.filter((i) => i.status === "duplicate")) {
    const m = String(d.matchNote || "").replace(/^Trùng ý với:\s*/, "");
    const orig = findOrig(items, m);
    if (!orig || !d.source || !d.source.url) continue;
    const r = await addEvidence(pb, orig, { url: d.source.url, title: d.source.title, channel: d.source.channel, date: d.source.date, trich: d.trich || "", at: d.createdAt || Date.now() });
    if (!d.dupOf) { d.dupOf = orig.id; await pb.setJSON("item/" + d.id, d); }
    if (r && r.item && r.item.evidence && r.item.evidence.length > 1) linked++;
    if (r && r.justConfirmed) confirmed.push(r.item.title);
  }
  const lv = { kiem_chung: 0, cung_co: 0, mot_nguon: 0 };
  for (const i of items.filter((x) => x.status !== "duplicate")) { const e = await pb.get("item/" + i.id, { type: "json" }); lv[evidenceLevel(e || i).level]++; }
  return { linked, confirmed, levels: lv };
}

export async function learnVideos(videos) {
  const pb = pbStore();
  let newItems = 0, dups = 0, read = 0; const notes = []; const confirmedNow = [];
  for (const v of videos.slice(0, 6)) {
    try {
      const allItems = (await readAll(pb, "item/")).filter((i) => ["new", "approved", "duplicate"].includes(i.status));
      const existing = allItems.slice(-150).map((i) => "- " + i.title).join("\n");
      const tr = await fcTranscript(v.id);
      const stamp = v.id + "_" + Date.now().toString(36);
      // nhật ký từng bước, để biết vì sao một video không ra ý (xem ở nhật ký hàm pb-learn-background trên Netlify và trang Playbook)
      const diag = { vid: v.id, title: S(v.title, 120), at: Date.now(), transcript: tr.ok ? "có (" + S(tr.lang, 8) + ", " + (tr.text || "").length + " ký tự)" : "không: " + S(tr.why, 200), claude: "", gemini: "", deep: "", items: 0 };
      const logDiag = async () => { console.log("[learn] " + JSON.stringify(diag)); try { const L = (await pb.get("learn/log", { type: "json" })) || []; await pb.setJSON("learn/log", [diag, ...L].slice(0, 20)); } catch (_) { /* bỏ qua */ } };
      const src = { title: S(v.title, 200), channel: S(v.channel || v.source, 80), url: "https://www.youtube.com/watch?v=" + v.id, date: S((v.published || "").slice(0, 10), 20) };
      // 1) Có phụ đề gốc: Claude đọc 1 lần, vừa viết phân tích sâu vừa rút các ý để duyệt (mỗi ý có trích dẫn + mốc phút)
      let data = null, deepD = null, deepNote = "", viaClaude = false, rv = { ok: false, why: "" };
      if (tr.ok) {
        const c = await claudeLearn(v, tr, existing);
        diag.claude = c.ok ? (c.data && Array.isArray(c.data.items) ? "ok, " + c.data.items.length + " ý" : "trả về sai dạng (không có items)") : "lỗi: " + S(c.why, 200);
        if (c.ok && c.data && Array.isArray(c.data.items)) { viaClaude = true; deepD = c.data; data = { tom_tat: c.data.tom_tat, items: c.data.items }; }
        else deepNote = "\n⚠️ Claude chưa phân tích được (" + esc(S(c.why || "kết quả rỗng", 150)) + "), chuyển sang Gemini rút ý.";
      }
      // 2) Không có phụ đề (hoặc Claude lỗi): Gemini xem video / đọc phụ đề rút ý, Claude kiểm lại như trước
      if (!viaClaude) {
        const prompt = "Bạn là chuyên gia quảng cáo Meta/Facebook và TikTok Shop, creative cho thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp). Xem video YouTube này và rút ra KIẾN THỨC ÁP DỤNG ĐƯỢC về quảng cáo, creative, angle, offer, test, scale, đo lường. Bỏ quảng cáo khóa học, chuyện phiếm.\n" +
          "Trả về JSON đúng dạng {\"tom_tat\":\"2 câu nói video nói về gì\",\"items\":[{\"topic\":\"kỹ năng ngắn gọn 2-4 chữ\",\"title\":\"tên ý một dòng\",\"summary\":\"giải thích 2-3 câu\",\"points\":[\"ý chính 1\",\"ý chính 2\"],\"applyForLightsoul\":\"cách dùng cụ thể cho LIGHTSOUL, hook khẳng định, không bịa số\",\"stage\":\"một trong nghien_cuu|chien_luoc|san_xuat|test|scale|chan_doan|nen|offer\",\"trich\":\"1-2 câu trích nguyên văn hoặc sát lời trong video làm bằng chứng, kèm mốc thời gian [mm:ss] nếu có\",\"duplicateOf\":\"tiêu đề mục đã có nếu ý này trùng, nếu không thì chuỗi rỗng\"}]}\n" +
          "Tối đa 6 mục, chỉ lấy mục có giá trị thật. Tiếng Việt. Các mục ĐÃ CÓ (đánh dấu duplicateOf nếu trùng ý):\n" + (existing || "(chưa có)");
        const g = await gemini(tr.ok
          ? [{ text: prompt.replace("Xem video YouTube này", "Đọc PHỤ ĐỀ GỐC (có mốc thời gian) của một video YouTube bên dưới") + "\n\nPHỤ ĐỀ GỐC:\n" + S(tr.text, 180000) }]
          : [{ fileData: { fileUri: "https://www.youtube.com/watch?v=" + v.id } }, { text: prompt }], { json: true }).catch(async (e) => { diag.gemini = "lỗi: " + S(e.message, 200); await logDiag(); throw e; });
        try { data = parseJson(g.text); } catch (e) { diag.gemini = "trả về không đọc được: " + S(g.text, 120); await logDiag(); throw e; }
        diag.gemini = "ok (" + S(g.model, 40) + "), " + (Array.isArray(data.items) ? data.items.length : 0) + " ý";
      }
      const items = Array.isArray(data.items) ? data.items.slice(0, viaClaude ? 8 : 6) : [];
      const saved = [];
      const drafts = items.filter((it) => it && it.title);
      if (!viaClaude && drafts.length) rv = await claudeReview(src, data.tom_tat, drafts.map((it) => ({ title: S(it.title, 160), summary: S(it.summary, 1200), points: it.points || [], applyForLightsoul: S(it.applyForLightsoul, 600), trich: S(it.trich, 500) })), tr);
      let ri = -1;
      for (const it of items) {
        if (!it || !it.title) continue;
        ri++;
        let review;
        if (viaClaude) {
          // Claude rút trực tiếp từ phụ đề: ý có trích dẫn kèm mốc phút thì "ok", thiếu bằng chứng thì "nghi_ngo"
          const hasQuote = S(it.trich, 500).length > 8 && /\d{1,2}:\d{2}/.test(String(it.trich || "") + " " + String(it.moc || ""));
          review = { by: "Claude", verdict: hasQuote ? "ok" : "nghi_ngo", note: hasQuote ? "Claude rút trực tiếp từ phụ đề gốc, có trích dẫn " + S(it.moc, 20) : "Thiếu trích dẫn có mốc thời gian trong phụ đề", at: Date.now() };
        } else {
          const rev = rv.ok ? (rv.items || []).find((r) => Number(r.i) === ri) : null;
          if (rev && rev.verdict === "sua") {
            if (rev.title) it.title = rev.title;
            if (rev.summary) it.summary = rev.summary;
            if (Array.isArray(rev.points) && rev.points.length) it.points = rev.points;
            if (rev.applyForLightsoul) it.applyForLightsoul = rev.applyForLightsoul;
          }
          review = rev ? { by: "Claude", verdict: ["ok", "sua", "nghi_ngo"].includes(rev.verdict) ? rev.verdict : "ok", note: S(rev.note, 300), at: Date.now() } : { by: "Gemini", verdict: "chua_kiem", note: rv.ok ? "Claude không trả kết quả cho mục này" : S(rv.why, 200), at: Date.now() };
        }
        const dup = S(it.duplicateOf, 160);
        const item = { id: uid("it_"), topic: S(it.topic, 60) || "Khác", title: S(it.title, 160), summary: S(it.summary, 1200), points: (it.points || []).slice(0, 8).map((p) => S(p, 400)), status: dup ? "duplicate" : "new", trich: S(it.trich, 500),
          matchSkill: dup ? "Mục đã có trong Playbook" : "", matchNote: dup ? "Trùng ý với: " + dup : "", applyForLightsoul: S(it.applyForLightsoul, 600), source: src, stage: STAGES[it.stage] ? it.stage : "", createdAt: Date.now(), decision: "", auto: true, review, basis: viaClaude ? "Claude đọc phụ đề gốc" : tr.ok ? "phụ đề gốc" : "Gemini xem video", card: stamp, cardN: saved.length };
        item.evidence = [{ url: src.url, title: src.title, channel: src.channel, date: src.date, trich: S(it.trich, 300), at: Date.now() }];
        if (dup) {
          // ý trùng = bằng chứng cho mục gốc: gắn nguồn mới vào mục gốc, đếm lại số kênh khác nhau
          const orig = findOrig(allItems, dup);
          if (orig) { item.dupOf = orig.id; const r = await addEvidence(pb, orig, item.evidence[0]); if (r && r.justConfirmed) confirmedNow.push(r.item); }
        }
        await pb.setJSON("item/" + item.id, item);
        allItems.push(item);
        saved.push(item); dup ? dups++ : newItems++;
      }
      const seen = (await pb.get("seen", { type: "json" })) || [];
      await pb.setJSON("seen", [...new Set([...seen, v.id])].slice(-3000));
      const q = (await pb.get("tg/queue", { type: "json" })) || {}; delete q[v.id]; await pb.setJSON("tg/queue", q);
      read++;
      // phân tích sâu: đã có sẵn từ lần đọc của Claude; nếu Claude lỗi ở trên mà có phụ đề thì thử viết riêng như trước
      if (tr.ok && !deepD) {
        const dp = await claudeDeep(v, tr);
        diag.deep = dp.ok && dp.data && dp.data.tom_tat ? "ok (viết riêng)" : "lỗi: " + S(dp.why || "kết quả rỗng", 200);
        if (dp.ok && dp.data && dp.data.tom_tat) deepD = dp.data;
        else deepNote += "\n⚠️ Claude chưa viết được bản phân tích sâu: " + esc(S(dp.why || "kết quả rỗng", 150));
      }
      if (!diag.deep) diag.deep = deepD && deepD.tom_tat ? "ok" : tr.ok ? "không có" : "bỏ qua (không có phụ đề)";
      diag.items = saved.length;
      await logDiag();
      if (deepD && deepD.tom_tat) {
        const d = deepD;
        const { items: _omit, ...dd } = d;
        await pb.setJSON("vid/" + v.id, Object.assign({}, dd, { id: v.id, tieu_de: S(v.title, 200), kenh: S(v.channel || v.source, 80), ngay: S((v.published || "").slice(0, 10), 20), do_dai: Math.max(1, Math.round(tr.durMs / 60000)) + " phút", giai_doan: STAGES[d.giai_doan] ? d.giai_doan : "", lien_ket: [], auto: true, by: "Claude (từ phụ đề Firecrawl)", updatedAt: Date.now() }));
        // bài đọc chi tiết soạn ở hàm nền riêng (không chiếm 15 phút của hàm học); giữ lại phụ đề để khỏi gọi Firecrawl lần nữa
        try {
          await pb.setJSON("tr/" + v.id, { text: tr.text, at: Date.now() });
          const { startArticle } = await import("./article.mjs");
          const a = await startArticle({ id: v.id, title: v.title, channel: v.channel || v.source });
          if (a.error) console.log("[article] " + v.id + ": " + a.error);
        } catch (e) { console.log("[article] " + v.id + ": " + e.message); }
        deepNote += "\n📘 Claude đã viết bản phân tích sâu: " + (Array.isArray(d.bai_hoc) ? d.bai_hoc.length : 0) + " bài học. Xem ở Playbook, thẻ Theo video.";
      }
      const head = (tr.ok ? "📄 Có phụ đề gốc (" + esc(tr.lang) + (tr.kind === "asr" ? ", tự sinh" : "") + ", ~" + Math.round(tr.durMs / 60000) + " phút), " + (viaClaude ? "Claude đọc và rút ý trực tiếp." : "Gemini rút ý, Claude đã đối chiếu.") : "⚠️ Không lấy được phụ đề (" + esc(S(tr.why, 100)) + "): Gemini xem video, chưa có bằng chứng gốc.");
      const card = { stamp, vid: v.id, title: S(v.title, 200), channel: S(src.channel, 80), ids: saved.map((x) => x.id), head, tomBy: deepD ? "Claude" : "Gemini", tom: S(deepD ? deepD.tom_tat : data.tom_tat, 500), dg: S(deepD && deepD.danh_gia, 260), deepFail: tr.ok && !deepD ? deepNote : "", createdAt: Date.now() };
      await pb.setJSON("tg/card/" + stamp, card);
      if (v.sched) {
        // video của lịch tuần: không gửi ngay, xếp vào hàng đợi để gửi vào buổi sáng (mỗi sáng 1 video)
        await pb.setJSON("week/ready/" + stamp, { stamp, vid: v.id, title: S(v.title, 200), channel: S(src.channel, 80), at: Date.now(), sent: false });
      } else {
        const rc = await renderCard(stamp);
        const sent = await sendTg(rc.text, rc.kb);
        if (sent && sent.ok && sent.result) { card.messageId = sent.result.message_id; await pb.setJSON("tg/card/" + stamp, card); }
      }
    } catch (e) {
      notes.push(S(v.title, 60) + ": " + e.message);
      await sendTg("⚠️ Không học được video <b>" + esc(v.title) + "</b>: " + esc(S(e.message, 300)) + "\nSẽ thử lại ở lần quét sau (tối đa 2 lần).");
    }
  }
  if (confirmedNow.length) {
    const seenT = new Set();
    await sendTg("🔬 <b>Kiến thức vừa được KIỂM CHỨNG</b> (xuất hiện ở ≥3 kênh khác nhau):\n" + confirmedNow.filter((x) => !seenT.has(x.id) && seenT.add(x.id)).map((x) => { const l = evidenceLevel(x); return "• " + esc(S(x.title, 120)) + " (" + l.chans + " kênh, " + l.vids + " video)"; }).join("\n")).catch(() => {});
  }
  const run = { id: uid("run_"), at: Date.now(), videos: read, newItems, duplicates: dups, note: "Tự động (hằng tuần). " + notes.join("; ").slice(0, 600), by: "Tự động" };
  await pb.setJSON("run/" + run.id, run);
  return run;
}

// ---------- thẻ tóm tắt một video gửi Telegram (bảng của Claude + nút duyệt) ----------
const tsOf = (x) => { const m = /(\d{1,2}:\d{2}(?::\d{2})?)/.exec(String(x.trich || "")) || /(\d{1,2}:\d{2}(?::\d{2})?)/.exec(String((x.review && x.review.note) || "")); return m ? m[1] : ""; };
const VLAB = { ok: "✅", sua: "✏️", nghi_ngo: "⚠️", chua_kiem: "⏳" };
export async function renderCard(stamp) {
  const pb = pbStore();
  const c = await pb.get("tg/card/" + stamp, { type: "json" });
  if (!c) return null;
  const items = [];
  for (const id of c.ids || []) { const it = await pb.get("item/" + id, { type: "json" }); if (it) items.push(it); }
  const lines = items.map((x, n) => {
    const st = x.status === "approved" ? "✔ Đã duyệt" : x.status === "rejected" ? "🗑 Đã bỏ" : x.status === "duplicate" ? "♻️ Trùng" : (VLAB[x.review && x.review.verdict] || "⏳");
    const ts = tsOf(x);
    const note = x.status === "new" && x.review && (x.review.verdict === "sua" || x.review.verdict === "nghi_ngo") ? "\n     <i>" + esc(S(x.review.note, 95)) + "</i>" : "";
    return (n + 1) + ". " + st + " · <b>" + esc(S(x.title, 80)) + "</b>" + (x.stage && STAGES[x.stage] ? " · " + esc(STAGES[x.stage]) : "") + (ts ? " · " + ts : "") + note;
  });
  const text = "🎬 <b>" + esc(c.title) + "</b> <i>(" + esc(c.channel) + ")</i>\n" + c.head + (c.deepFail ? c.deepFail : "") +
    "\n\n<b>Tóm tắt của " + (c.tomBy === "Claude" ? "Claude" : "Gemini, chưa có bản Claude") + "</b>\n" + esc(c.tom) + (c.dg ? "\n<i>Đánh giá: " + esc(c.dg) + "</i>" : "") +
    "\n\n<b>Các mục rút ra (" + items.length + ")</b>\n" + (lines.join("\n") || "Không có mục nào.") +
    "\n\n<i>✅ khớp phụ đề · ✏️ Claude đã sửa · ⚠️ nghi ngờ · ⏳ chưa kiểm · ♻️ trùng kiến thức cũ</i>";
  const pend = items.filter((x) => x.status === "new");
  const okp = pend.filter((x) => x.review && x.review.verdict === "ok");
  const kb = [];
  if (okp.length) kb.push([{ text: "✅ Duyệt tất cả mục khớp (" + okp.length + ")", callback_data: "aa:" + stamp }]);
  for (const x of pend) { const n = items.indexOf(x) + 1; kb.push([{ text: "✅ Duyệt " + n, callback_data: "ap:" + x.id }, { text: "🗑 Bỏ " + n, callback_data: "rj:" + x.id }]); }
  kb.push([{ text: "📘 Mở phân tích sâu", url: BASE() + "/playbook.html#video=" + c.vid }]);
  return { text: S(text, 3800), kb, card: c, items };
}
export async function approveCardOk(stamp) {
  const rc = await renderCard(stamp);
  if (!rc) return 0;
  let n = 0;
  for (const x of rc.items) if (x.status === "new" && x.review && x.review.verdict === "ok") { await decideItem(x.id, "approved"); n++; }
  return n;
}

// ---------- duyệt từ Telegram ----------
export async function decideItem(id, status) {
  const pb = pbStore();
  const it = await pb.get("item/" + S(id, 80), { type: "json" });
  if (!it) return null;
  it.status = status; it.decision = "Telegram"; it.decidedAt = Date.now();
  await pb.setJSON("item/" + it.id, it);
  if (status === "approved") await triggerSysRebuild();
  return it;
}

// ---------- tự viết lại phần chữ tổng hợp của Bản đồ hệ thống sau khi bạn duyệt ----------
// Đánh dấu "cần cập nhật" rồi gọi hàm nền; hàm nền đợi 90 giây (gom nhiều lần duyệt liên tiếp) rồi mới chạy một lần.
export async function triggerSysRebuild() {
  try {
    const stamp = Date.now();
    await pbStore().setJSON("sys/dirty", { at: stamp });
    const url = (process.env.URL || BASE()) + "/.netlify/functions/pb-system-background";
    await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ stamp }) }).catch(() => null);
  } catch (e) { /* không chặn việc duyệt */ }
}
// Claude so ý mới duyệt với phần chi tiết của từng giai đoạn rồi ĐỀ XUẤT bổ sung (nguyên lý, cách làm, sai lầm, chỉ số, mâu thuẫn).
// Đề xuất vào hàng chờ "suggest"; bạn duyệt trong Hệ thống thì mới ghi vào Bản đồ.
const SG_KINDS = ["nguyen_ly", "cach_lam", "sai_lam", "chi_bao", "lightsoul", "luu_y", "mau_thuan"];
export async function proposeSystem(stamp) {
  const pb = pbStore();
  const dirty = await pb.get("sys/dirty", { type: "json" });
  if (stamp && dirty && dirty.at !== stamp) return { skipped: "có lần duyệt mới hơn" };
  const sys = await pb.get("system", { type: "json" });
  if (!sys) return { skipped: "chưa có bản đồ hệ thống" };
  const done = new Set((await pb.get("sys/proposed", { type: "json" })) || []);
  const items = (await readAll(pb, "item/")).filter((i) => i.status === "approved" && i.stage && !done.has(i.id)).slice(0, 30); // phần còn lại để lần sau
  if (!items.length) return { ok: true, proposed: 0 };
  const nodes = (sys.giai_doan || []).concat(sys.lop_nen || []);
  const byStage = {};
  for (const i of items.slice(0, 30)) (byStage[i.stage] = byStage[i.stage] || []).push(i);
  const blocks = nodes.filter((g) => byStage[g.key]).map((g) => "## " + g.key + " - " + g.ten + "\nHIỆN CÓ trong bản đồ: " + S(JSON.stringify(g.phan_tich || {}), 3200) + "\nÝ MỚI VỪA DUYỆT:\n" + byStage[g.key].map((i) => "- " + S(i.title, 120) + ": " + S(i.summary, 320) + (i.applyForLightsoul ? " | Áp dụng: " + S(i.applyForLightsoul, 200) : "") + " [video: " + S(i.source && i.source.title, 80) + "]").join("\n"));
  if (!blocks.length) { await pb.setJSON("sys/proposed", [...done, ...items.map((i) => i.id)].slice(-1500)); return { ok: true, proposed: 0 }; }
  const prompt = "Bạn đang giúp một hệ thống kiến thức Meta Ads/creative của thương hiệu đèn trang trí LIGHTSOUL tự hoàn thiện. Dưới đây, với mỗi giai đoạn, là phần chi tiết HIỆN CÓ và các ý MỚI vừa được người dùng duyệt. Hãy đề xuất tối đa 8 bổ sung cho bản đồ, CHỈ khi ý mới thật sự thêm điều chưa có hoặc mâu thuẫn với điều đã có. Bỏ qua ý đã có sẵn hoặc chỉ nhắc lại. Không thêm kiến thức ngoài các ý mới, không bịa số liệu. loai là một trong: nguyen_ly (ten + y), cach_lam (một bước làm), sai_lam, chi_bao, lightsoul (áp dụng riêng cho LIGHTSOUL), luu_y (cần kiểm chứng), mau_thuan (ý mới ngược với điều đã có: điền ben_a là điều cũ, ben_b là điều mới, goi_y là cách xử lý cho LIGHTSOUL). Viết tiếng Việt, y tối đa 300 ký tự.\nTrả về JSON {\"de_xuat\":[{\"stage\":\"khóa giai đoạn\",\"loai\":\"\",\"ten\":\"tên ngắn\",\"y\":\"\",\"ben_a\":\"\",\"ben_b\":\"\",\"goi_y\":\"\",\"video\":\"tên video nguồn\"}]}. Nếu không có gì đáng thêm, trả {\"de_xuat\":[]}.\n\n" + blocks.join("\n\n");
  const c = await claudeCall(prompt.replace("tối đa 8 bổ sung", "tối đa 6 bổ sung, mỗi mục ngắn gọn").replace("y tối đa 300 ký tự", "y tối đa 250 ký tự; các trường không dùng để chuỗi rỗng"), 16000);
  if (!c.ok) { await pb.setJSON("sys/lastpropose", { at: Date.now(), ok: false, why: c.why }); return { ok: false, why: c.why }; }
  const list = (Array.isArray(c.data.de_xuat) ? c.data.de_xuat : []).filter((x) => x && nodes.some((g) => g.key === x.stage) && SG_KINDS.includes(x.loai) && (x.y || x.ben_b)).slice(0, 8);
  const arr = (await pb.get("suggest", { type: "json" })) || [];
  const have = new Set(arr.map((x) => (x.ten || "") + "|" + (x.y || "")));
  let added = 0;
  for (const x of list) {
    const key = S(x.ten, 160) + "|" + S(x.y, 700);
    if (have.has(key)) continue;
    arr.push({ id: uid("sg_"), stage: S(x.stage, 20), loai: x.loai, ten: S(x.ten, 160), y: S(x.y, 700), ben_a: S(x.ben_a, 400), ben_b: S(x.ben_b, 400), goi_y: S(x.goi_y, 500), video: S(x.video, 160), status: "pending", at: Date.now() });
    added++;
  }
  await pb.setJSON("suggest", arr.slice(-200));
  await pb.setJSON("sys/proposed", [...done, ...items.map((i) => i.id)].slice(-1500));
  await pb.setJSON("sys/lastpropose", { at: Date.now(), ok: true, added });
  if (added) await sendTg("🧩 <b>Hệ thống đề xuất " + added + " bổ sung</b> cho Bản đồ từ kiến thức bạn vừa duyệt (nguyên lý, cách làm, mâu thuẫn...). Duyệt để ghi vào Bản đồ:\n" + BASE() + "/playbook.html#tab=system");
  return { ok: true, proposed: added };
}
// ---------- Quy trình làm chi tiết cho từng giai đoạn ----------
// Claude soạn từ ý đã duyệt + phân tích sâu các video của giai đoạn. Lần đầu ghi thẳng vào proc/<key>;
// các lần sau chỉ ghi vào proc_draft/<key> (bản đề xuất) để bạn duyệt mới thay bản đang dùng.
export async function buildProcess(keys, opt) {
  const o = opt || {};
  const pb = pbStore();
  const sys = await pb.get("system", { type: "json" });
  if (!sys) return { skipped: "chưa có bản đồ hệ thống" };
  const nodes = (sys.giai_doan || []).concat(sys.lop_nen || []).filter((g) => !keys || !keys.length || keys.includes(g.key));
  const items = (await readAll(pb, "item/")).filter((i) => i.status === "approved");
  const vids = await readAll(pb, "vid/");
  const out = { made: [], drafted: [], failed: [] };
  const one = async (g) => {
    const its = items.filter((i) => i.stage === g.key).slice(0, 25);
    const vs = vids.filter((v) => v.giai_doan === g.key || (v.giai_doan_phu || []).includes(g.key)).slice(0, 6);
    const cur = await pb.get("proc/" + g.key, { type: "json" });
    const src = "Giai đoạn: " + g.ten + (g.cau_hoi ? " (câu hỏi: " + g.cau_hoi + ")" : "") + "\nTóm tắt: " + S(g.tom_tat, 800) + "\nPhân tích hiện có: " + S(JSON.stringify(g.phan_tich || {}), 3500) +
      "\n\nÝ ĐÃ DUYỆT:\n" + its.map((i) => "- " + S(i.title, 120) + ": " + S(i.summary, 300) + (i.applyForLightsoul ? " | Áp dụng: " + S(i.applyForLightsoul, 200) : "") + " [" + S(i.source && i.source.title, 70) + "]").join("\n") +
      "\n\nPHÂN TÍCH SÂU VIDEO:\n" + vs.map((v) => "# " + S(v.tieu_de, 100) + " (" + S(v.kenh, 40) + "): " + S(JSON.stringify({ bai_hoc: (v.bai_hoc || []).slice(0, 6).map((b) => b.y + ": " + b.giai_thich), sai_lam: v.sai_lam, ap_dung: v.ap_dung }), 1800)).join("\n");
    const prompt = "Bạn viết QUY TRÌNH LÀM chi tiết, dùng được ngay, cho thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp) ở giai đoạn này của hệ thống creative Meta Ads. Chỉ dựa vào tài liệu bên dưới; không thêm kiến thức ngoài, không bịa số liệu. Con số ngưỡng (CTR, tần suất, ngân sách...) chỉ được đưa vào khi tài liệu có, và phải ghi nguồn; nếu cần con số mà tài liệu không có, ghi [lấy số LIGHTSOUL] và đưa vào can_so_lieu_lightsoul. Mỗi bước phải cụ thể đến mức người mới đọc xong làm được: ai làm gì, làm thế nào, xong thì ra cái gì. Viết tiếng Việt, không emoji.\n" +
      "Trả về JSON đúng dạng: {\"muc_tieu\":\"1-2 câu\",\"khi_nao\":\"khi nào chạy quy trình này, bao lâu một lần\",\"dau_vao\":[\"cần có gì trước khi bắt đầu\"],\"buoc\":[{\"ten\":\"tên bước\",\"lam_gi\":\"2-4 câu cụ thể\",\"ket_qua\":\"đầu ra của bước\",\"nguon\":\"tên video hoặc ý làm căn cứ\"}],\"quy_tac_quyet_dinh\":[{\"neu\":\"điều kiện\",\"thi\":\"việc làm\",\"nguon\":\"\"}],\"mau\":[{\"ten\":\"tên biểu mẫu\",\"noi_dung\":\"khung điền sẵn, chỗ cần điền ghi [..]\"}],\"dau_ra\":[\"sản phẩm cuối của giai đoạn\"],\"kiem_tra\":[\"câu tự kiểm sau khi làm xong\"],\"can_so_lieu_lightsoul\":[\"số cần lấy từ dữ liệu LIGHTSOUL thay vì số của diễn giả\"],\"ghi_chu_do_tin_cay\":\"chỗ nào chỉ là lời một diễn giả, cần kiểm chứng\"}\n" +
      "Số lượng: buoc 5-9, quy_tac_quyet_dinh 3-7, mau 1-3 (ngắn).\n" + (cur ? "\nĐÂY LÀ BẢN CẬP NHẬT: bản đang dùng là " + S(JSON.stringify(cur), 5000) + "\nGiữ nguyên phần còn đúng, chỉ sửa và thêm theo ý mới.\n" : "") + "\n" + src;
    const c = await claudeCall(prompt, 14000);
    if (!c.ok || !c.data || !Array.isArray(c.data.buoc) || !c.data.buoc.length) { out.failed.push(g.key + ": " + (c.why || "kết quả không đúng dạng")); return; }
    const d = Object.assign({}, c.data, { at: Date.now(), tu: its.length + " ý đã duyệt, " + vs.length + " video" });
    if (cur && !o.force) { await pb.setJSON("proc_draft/" + g.key, d); out.drafted.push(g.key); }
    else { await pb.setJSON("proc/" + g.key, d); out.made.push(g.key); }
  };
  for (let i = 0; i < nodes.length; i += 4) await Promise.all(nodes.slice(i, i + 4).map((g) => one(g).catch((e) => out.failed.push(g.key + ": " + S(e.message, 120)))));
  await pb.setJSON("proc/last", { at: Date.now(), made: out.made.length, drafted: out.drafted.length, failed: out.failed.slice(0, 4) });
  const touched = new Set([...out.made, ...out.drafted]);
  if (touched.size) { const seen = (await pb.get("sys/procseen", { type: "json" })) || []; await pb.setJSON("sys/procseen", [...new Set([...seen, ...items.filter((i) => touched.has(i.stage)).map((i) => i.id)])].slice(-1500)); }
  if (out.made.length || out.drafted.length) await sendTg("🛠 <b>Quy trình làm đã " + (out.drafted.length ? "có bản cập nhật chờ bạn duyệt" : "được soạn") + "</b> cho " + (out.made.length + out.drafted.length) + " giai đoạn.\n" + BASE() + "/playbook.html#tab=system");
  return out;
}
// tự soạn lại quy trình của giai đoạn nào có từ 3 ý đã duyệt mới kể từ lần soạn trước
export async function autoProcess(stamp) {
  const pb = pbStore();
  const dirty = await pb.get("sys/dirty", { type: "json" });
  if (stamp && dirty && dirty.at !== stamp) return { skipped: "có lần duyệt mới hơn" };
  const seen = new Set((await pb.get("sys/procseen", { type: "json" })) || []);
  const items = (await readAll(pb, "item/")).filter((i) => i.status === "approved" && i.stage && !seen.has(i.id));
  const cnt = {};
  for (const i of items) cnt[i.stage] = (cnt[i.stage] || 0) + 1;
  const keys = Object.keys(cnt).filter((k) => cnt[k] >= 3);
  if (!keys.length) return { ok: true, keys: [] };
  const r = await buildProcess(keys, {});
  // chỉ đánh dấu "đã xử lý" giai đoạn soạn thành công; giai đoạn lỗi (vd. Claude hết tiền) để lần sau thử lại
  const done = new Set([...((r && r.made) || []), ...((r && r.drafted) || [])]);
  await pb.setJSON("sys/procseen", [...seen, ...items.filter((i) => done.has(i.stage)).map((i) => i.id)].slice(-1500));
  return r;
}
const ytId = (u) => { const m = String(u || "").match(/(?:v=|youtu\.be\/)([\w-]{11})/); return m ? m[1] : ""; };
export async function rebuildSystem(stamp) {
  const pb = pbStore();
  const dirty = await pb.get("sys/dirty", { type: "json" });
  if (stamp && dirty && dirty.at !== stamp) return { skipped: "có lần duyệt mới hơn, lần đó sẽ cập nhật" };
  const sys = await pb.get("system", { type: "json" });
  if (!sys) return { skipped: "chưa có bản đồ hệ thống" };
  const items = await readAll(pb, "item/");
  const vids = await readAll(pb, "vid/");
  const ids = new Set(), chans = new Set();
  for (const v of vids) { if (v.id) ids.add(v.id); if (v.kenh) chans.add(v.kenh); }
  for (const i of items) { const id = ytId(i.source && i.source.url); if (id) ids.add(id); if (i.source && i.source.channel) chans.add(i.source.channel); }
  const ap = items.filter((i) => i.status === "approved");
  const nodes = (sys.giai_doan || []).concat(sys.lop_nen || []);
  const byStage = {};
  for (const i of ap) (byStage[i.stage || "khac"] = byStage[i.stage || "khac"] || []).push("- " + S(i.title, 120) + ": " + S(i.summary, 220));
  const cur = { tieu_de: sys.tieu_de, mo_ta: sys.mo_ta, cong_thuc_giai_thich: sys.cong_thuc_giai_thich, giai_doan: (sys.giai_doan || []).map((g) => ({ key: g.key, ten: g.ten, cau_hoi: g.cau_hoi, tom_tat: g.tom_tat })), lop_nen: (sys.lop_nen || []).map((g) => ({ key: g.key, ten: g.ten, cau_hoi: g.cau_hoi, tom_tat: g.tom_tat })) };
  const prompt = "Bạn đang cập nhật phần chữ tổng hợp của 'Bản đồ hệ thống' trong Playbook quảng cáo Meta của thương hiệu đèn trang trí LIGHTSOUL. Dưới đây là bản hiện tại và toàn bộ kiến thức ĐÃ DUYỆT theo giai đoạn. Viết lại để phản ánh đúng kiến thức đã duyệt, đặc biệt phần mới thêm. Quy tắc: (1) chỉ dựa vào kiến thức đã duyệt và bản hiện tại, không thêm kiến thức ngoài, không bịa số liệu; (2) giữ văn phong, độ dài và cấu trúc câu của bản hiện tại, chỉ sửa chỗ cần; nếu một trường không cần đổi thì chép lại y nguyên; (3) trong tieu_de dùng ĐÚNG số liệu này: " + ids.size + " video của " + chans.size + " kênh (" + [...chans].join(", ") + "); (4) tom_tat của mỗi giai đoạn CHỈ chứa ý trả lời câu hỏi của giai đoạn đó (trường cau_hoi, ví dụ giai đoạn chọn angle chỉ nói angle, persona, tầng nhận thức); ý được gán nhầm giai đoạn (ví dụ cấu trúc campaign, ngân sách, trang đích, hàng tồn nằm trong giai đoạn angle) thì đưa vào tom_tat của giai đoạn hoặc lớp đúng, không để ở giai đoạn sai, không bỏ mất; (5) tiếng Việt, không emoji.\n" +
    "Trả về JSON đúng dạng {\"tieu_de\":\"\",\"mo_ta\":\"\",\"cong_thuc_giai_thich\":\"\",\"giai_doan\":[{\"key\":\"\",\"tom_tat\":\"\"}],\"lop_nen\":[{\"key\":\"\",\"tom_tat\":\"\"}],\"thay_doi\":\"1-2 câu nói đã đổi gì\"} với đủ các key giai đoạn như bản hiện tại.\n\nBẢN HIỆN TẠI:\n" + JSON.stringify(cur) + "\n\nKIẾN THỨC ĐÃ DUYỆT (" + ap.length + " mục) THEO GIAI ĐOẠN:\n" + nodes.map((g) => "## " + g.key + " - " + g.ten + "\n" + (byStage[g.key] || ["(chưa có)"]).slice(0, 40).join("\n")).join("\n\n");
  const c = await claudeCall(prompt, 8000);
  if (!c.ok) { await pb.setJSON("sys/last", { at: Date.now(), ok: false, why: c.why }); return { ok: false, why: c.why }; }
  const d = c.data || {};
  const ok = (s, old) => typeof s === "string" && s.trim().length > 20 && s.length < 2500 && s.length < (String(old || "").length || 400) * 2.5 + 200;
  const next = JSON.parse(JSON.stringify(sys));
  let changed = 0;
  if (!sys.lockAuto) for (const k of ["tieu_de", "mo_ta", "cong_thuc_giai_thich"]) if (ok(d[k], sys[k]) && d[k].trim() !== String(sys[k] || "").trim()) { next[k] = d[k].trim(); changed++; }
  for (const lst of ["giai_doan", "lop_nen"]) for (const g of (d[lst] || [])) {
    const n = (next[lst] || []).find((x) => x.key === g.key);
    if (n && !n.lockAuto && ok(g.tom_tat, n.tom_tat) && g.tom_tat.trim() !== String(n.tom_tat || "").trim()) { n.tom_tat = g.tom_tat.trim(); changed++; }
  }
  if (!changed) { await pb.setJSON("sys/last", { at: Date.now(), ok: true, changed: 0 }); return { ok: true, changed: 0 }; }
  await pb.setJSON("system_prev", sys); // bản trước, để khôi phục được
  next.updatedAt = Date.now(); next.autoUpdatedAt = Date.now(); next.autoNote = S(d.thay_doi, 300);
  await pb.setJSON("system", next);
  await pb.setJSON("sys/last", { at: Date.now(), ok: true, changed, note: next.autoNote });
  await sendTg("🗺 <b>Bản đồ hệ thống đã cập nhật</b> theo kiến thức bạn vừa duyệt (" + changed + " đoạn chữ).\n" + esc(next.autoNote) + "\n" + BASE() + "/playbook.html");
  return { ok: true, changed };
}

// ---------- lộ trình học hằng ngày: vòng 6 ngày theo 6 giai đoạn, Chủ nhật ôn lại ----------
const DAYS = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const itemLink = (i) => BASE() + "/playbook.html#item=" + i.id;
const vidTitle = async (pb, id) => { const v = await pb.get("vid/" + id, { type: "json" }); return (v && v.tieu_de) || ""; };
async function aiLines(prompt) { try { return (await gemini([{ text: prompt }])).text.trim(); } catch (e) { return ""; } }
// ---------- ôn tập: câu hỏi tự kiểm tra (Claude ra đề, đáp án ẩn) và nhắc lại theo chu kỳ ----------
async function quizBlock(list) {
  const src = (list || []).filter(Boolean).slice(0, 4);
  if (!src.length) return "";
  const prompt = "Bạn ra câu hỏi ôn tập cho chủ shop đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp) từ các kiến thức đã duyệt dưới đây. Viết đúng 3 câu hỏi tiếng Việt, ngắn, kiểm tra HIỂU chứ không chỉ nhớ chữ: 1 câu nhớ ý chính, 1 câu tình huống áp dụng cho LIGHTSOUL, 1 câu 'vì sao'. Chỉ dựa vào nội dung dưới đây, không bịa số liệu. Mỗi câu kèm đáp án 1-2 câu. Trả về JSON {\"cau\":[{\"hoi\":\"\",\"dap_an\":\"\"}]}.\n\n" + JSON.stringify(src.map((i) => ({ tieu_de: i.title, tom_tat: S(i.summary, 400), y_chinh: (i.points || []).slice(0, 4), ap_dung: S(i.applyForLightsoul, 250) })));
  const c = await claudeCall(prompt, 2500);
  const qs = c.ok && c.data && Array.isArray(c.data.cau) ? c.data.cau.filter((x) => x && x.hoi).slice(0, 3) : [];
  if (!qs.length) return "";
  return "🧠 <b>Ôn nhanh (2 phút): tự trả lời trước, rồi bấm vào ô đen xem đáp án</b>\n" + qs.map((x, k) => (k + 1) + ". " + esc(S(x.hoi, 300)) + "\n<tg-spoiler>Đáp án: " + esc(S(x.dap_an, 400)) + "</tg-spoiler>").join("\n\n");
}
// ý đến hạn nhắc lại: lần đầu sau 3 ngày kể từ lúc duyệt, rồi 7, 14, 30 ngày
function pickDue(approved, rev, skip) {
  const gap = (n) => (n === 0 ? 3 : n === 1 ? 7 : n === 2 ? 14 : 30) * 864e5;
  let best = null, bestOver = 0;
  for (const i of approved) {
    if (skip && skip.has(i.id)) continue;
    const r = rev[i.id], base = r ? r.at : (i.decidedAt || i.createdAt || 0), over = Date.now() - (base + gap(r ? r.n : 0));
    if (over >= 0 && (!best || over > bestOver)) { best = i; bestOver = over; }
  }
  return best;
}
export async function buildDigest(opt) {
  const o = opt || {};
  const pb = pbStore();
  const rev = (await pb.get("tg/rev", { type: "json" })) || {};
  const sys = (await pb.get("system", { type: "json" })) || {};
  const gd = Array.isArray(sys.giai_doan) && sys.giai_doan.length ? sys.giai_doan : Object.keys(STAGES).slice(0, 6).map((k, n) => ({ key: k, so: n + 1, ten: STAGES[k] }));
  const vn = new Date(Date.now() + 7 * 3600 * 1000);
  const dow = o.dow != null ? o.dow : vn.getUTCDay();
  const items = await readAll(pb, "item/");
  const approved = items.filter((i) => i.status === "approved");
  const pending = items.filter((i) => i.status === "new");
  let log = (await pb.get("tg/log", { type: "json" })) || [];
  let body = "";
  if (dow === 0) {
    const since = Date.now() - 7 * 864e5, ids = [...new Set(log.filter((l) => l.at >= since).map((l) => l.id))];
    const week = approved.filter((i) => ids.includes(i.id)).slice(0, 4);
    const prin = Array.isArray(sys.nguyen_ly) && sys.nguyen_ly.length ? sys.nguyen_ly[Math.floor(Date.now() / 6048e5) % sys.nguyen_ly.length] : null;
    if (week.length) {
      const quiz = await quizBlock(week);
      body = "🔁 <b>Chủ nhật: ôn lại tuần này</b>\n\n" + week.map((i, k) => (k + 1) + ". <a href=\"" + itemLink(i) + "\">" + esc(i.title) + "</a>" + (i.stage && STAGES[i.stage] ? " <i>(" + esc(STAGES[i.stage]) + ")</i>" : "")).join("\n") + (quiz ? "\n\n" + quiz : "");
    } else body = "🔁 <b>Chủ nhật: ôn lại tuần này</b>\n\nTuần này chưa có kiến thức nào được gửi để ôn. Duyệt thêm kiến thức, từ thứ Hai bài học sẽ chạy lại.";
    if (prin) body += "\n\n💡 <b>Nguyên lý nền tảng của tuần:</b> " + esc(prin.ten) + ". " + esc(S(prin.y, 300));
  } else {
    const idx = Math.min(dow - 1, gd.length - 1), g = gd[idx];
    o._stage = g.key;
    const last = {}; for (const l of log) if (l.stage === g.key) last[l.id] = l.at;
    const pool = approved.filter((i) => i.stage === g.key).sort((a, b) => (last[a.id] || 0) - (last[b.id] || 0));
    const pick = pool.slice(0, 3);
    const dots = gd.map((x, n) => (n < idx ? "●" : n === idx ? "◉" : "○")).join(" ");
    const P = g.phan_tich || {};
    const noTok = (t) => String(t || "").replace(/\{\{[\w-]{11}(?:@[\d:]+)?\}\}/g, "").replace(/[ \t]+(\n|$)/g, "$1").trim();
    const sec = (icon, title, arr, n, len, ord) => (arr && arr.length ? "\n\n" + icon + " <b>" + title + "</b>\n" + arr.slice(0, n).map((x, k) => (ord ? (k + 1) + ". " : "• ") + esc(S(noTok(x), len))).join("\n") : "");
    const vids = []; for (const id of (g.video || []).slice(0, 3)) vids.push({ id, t: (await vidTitle(pb, id)) || "Video " + id });
    // Nội dung giống mục giai đoạn trong Bản đồ hệ thống: ý chính, nguyên lý, cách làm, sai lầm, chỉ số, áp dụng
    body = "☀️ <b>" + DAYS[dow] + " · Giai đoạn " + (g.so || idx + 1) + "/" + gd.length + ": " + esc(g.ten) + "</b>\n" + dots + "\n<i>Câu hỏi cốt lõi: " + esc(S(g.cau_hoi, 200)) + "</i>\n\n" + esc(S(noTok(g.tom_tat).split("\n").map((x) => "• " + x).join("\n"), 700));
    if (P.y_chinh) body += "\n\n💡 <b>Ý chính:</b> " + esc(S(noTok(P.y_chinh), 500));
    body += sec("🧭", "Nguyên lý cần nắm", (P.nguyen_ly || []).map((x) => x.ten + ". " + x.y), 5, 320, false);
    body += sec("🛠", "Cách làm, theo thứ tự", P.cach_lam, 7, 260, true);
    body += sec("⚠️", "Sai lầm hay gặp", P.sai_lam, 5, 220, false);
    body += sec("📊", "Chỉ số cần theo dõi", P.chi_bao, 5, 140, false);
    body += sec("💡", "Áp dụng cho LIGHTSOUL", P.lightsoul, 5, 260, false);
    body += sec("🔎", "Lưu ý, cần kiểm chứng", P.luu_y, 3, 220, false);
    const PR = await pb.get("proc/" + g.key, { type: "json" });
    if (PR && Array.isArray(PR.buoc) && PR.buoc.length) body += "\n\n🛠 <b>Quy trình làm:</b> " + PR.buoc.slice(0, 9).map((b) => esc(S(b.ten, 50))).join(" → ") + "\n<a href=\"" + BASE() + "/playbook.html#tab=system\">Xem từng bước chi tiết</a>";
    if (g.dau_ra) body += "\n\n📤 <b>Đầu ra của giai đoạn:</b> " + esc(S(g.dau_ra, 220));
    if (P.cach_lam && P.cach_lam.length) body += "\n\n🎯 <b>Việc làm thử hôm nay:</b> " + esc(S(P.cach_lam[0], 300));
    if (pick.length) body += "\n\n📚 <b>Kiến thức bạn đã duyệt cho giai đoạn này</b>\n" + pick.map((i, k) => (k + 1) + ". 📍 <a href=\"" + itemLink(i) + "\">" + esc(i.title) + "</a>").join("\n");
    else body += "\n\n📚 Giai đoạn này chưa có ý nào được bạn duyệt.";
    // ý mới tuần này, chưa duyệt, thuộc giai đoạn này (gắn nhãn mức kiểm chứng để bạn biết độ chắc)
    const LV = { kiem_chung: "🔬 đã kiểm chứng", cung_co: "🟡 đang củng cố", mot_nguon: "⚪ 1 nguồn" };
    const fresh = pending.filter((i) => i.stage === g.key && i.createdAt >= Date.now() - 14 * 864e5 && !(i.review && i.review.verdict === "nghi_ngo"))
      .sort((a, b) => ["mot_nguon", "cung_co", "kiem_chung"].indexOf(evidenceLevel(b).level) - ["mot_nguon", "cung_co", "kiem_chung"].indexOf(evidenceLevel(a).level)).slice(0, 3);
    if (fresh.length) body += "\n\n🆕 <b>Ý mới tuần này, chưa duyệt (chờ Chủ nhật)</b>\n" + fresh.map((i, k) => (k + 1) + ". <a href=\"" + itemLink(i) + "\">" + esc(i.title) + "</a> · " + LV[evidenceLevel(i).level] + (i.source && i.source.channel ? " · " + esc(S(i.source.channel, 40)) : "")).join("\n");
    if (vids.length) body += "\n\n🎬 <b>Video nên xem:</b>\n" + vids.map((v) => "• <a href=\"https://www.youtube.com/watch?v=" + v.id + "\">" + esc(S(v.t, 100)) + "</a>").join("\n");
    if ((g.skills || []).length) body += "\n🧩 <b>Skill liên quan:</b> " + g.skills.map(esc).join(", ");
    body += "\n🗺 <a href=\"" + BASE() + "/playbook.html#tab=system\">Mở Bản đồ hệ thống</a>";
    // ôn tập: nhắc lại một ý đã học từ trước (chu kỳ 3-7-14-30 ngày) và ra 3 câu hỏi tự kiểm tra
    const due = pickDue(approved, rev, new Set(pick.map((i) => i.id)));
    if (due) body += "\n\n🔁 <b>Nhắc lại ý đã học" + (rev[due.id] ? "" : " cách đây vài ngày") + "</b>\n📍 <a href=\"" + itemLink(due) + "\">" + esc(due.title) + "</a>" + (due.stage && STAGES[due.stage] ? " <i>(" + esc(STAGES[due.stage]) + ")</i>" : "") + "\n" + esc(S(due.summary, 220));
    const quiz = await quizBlock([...pick.slice(0, 2), due]);
    if (quiz) body += "\n\n" + quiz;
    if (!o.dry && due) { rev[due.id] = { n: ((rev[due.id] || {}).n || 0) + 1, at: Date.now() }; await pb.setJSON("tg/rev", rev); }
    if (!o.dry) { log = [...log, ...pick.map((i) => ({ id: i.id, at: Date.now(), stage: g.key }))].slice(-400); await pb.setJSON("tg/log", log); }
  }
  if (pending.length) body += "\n\n📥 Còn " + pending.length + " mục chờ bạn duyệt: <a href=\"" + BASE() + "/playbook.html#tab=new\">mở danh sách</a>";
  return body;
}
// Telegram giới hạn 4096 ký tự: bản tin dài được cắt ở ranh giới đoạn rồi gửi thành nhiều tin liên tiếp
function splitMsg(text, max) {
  const parts = []; let cur = "";
  for (const para of String(text).split("\n\n")) {
    if (cur && (cur + "\n\n" + para).length > max) { parts.push(cur); cur = para; }
    else cur = cur ? cur + "\n\n" + para : para;
  }
  if (cur) parts.push(cur);
  return parts;
}
// ---------- buổi sáng: bản phân tích của 1 video trong tuần (Chủ nhật: nhắc duyệt) ----------
export async function sendMorning(opt) {
  const o = opt || {};
  const pb = pbStore();
  const vn = new Date(Date.now() + 7 * 3600 * 1000);
  const dow = o.dow != null ? o.dow : vn.getUTCDay();
  if (dow === 0) {
    const pend = (await readAll(pb, "item/")).filter((i) => i.status === "new" && !(i.review && i.review.verdict === "nghi_ngo"));
    const rank = { kiem_chung: 2, cung_co: 1, mot_nguon: 0 };
    pend.sort((a, b) => rank[evidenceLevel(b).level] - rank[evidenceLevel(a).level] || (b.createdAt || 0) - (a.createdAt || 0));
    const LV = { kiem_chung: "🔬", cung_co: "🟡", mot_nguon: "⚪" };
    const top = pend.slice(0, 10);
    const t = GREET + "📝 <b>Chủ nhật: ngày duyệt kiến thức tuần này</b>\nCó " + pend.length + " ý đang chờ. Xếp theo mức kiểm chứng (🔬 ≥3 kênh · 🟡 2 kênh · ⚪ 1 nguồn), ý chắc nhất ở trên:\n\n" +
      (top.length ? top.map((i, k) => (k + 1) + ". " + LV[evidenceLevel(i).level] + " <a href=\"" + itemLink(i) + "\">" + esc(S(i.title, 90)) + "</a>" + (i.stage && STAGES[i.stage] ? " <i>(" + esc(STAGES[i.stage]) + ")</i>" : "")).join("\n") : "Không có ý nào chờ duyệt.") +
      "\n\n👉 <a href=\"" + BASE() + "/playbook.html#tab=new\">Mở màn hình duyệt</a>. Duyệt xong, hệ thống tự cập nhật Bản đồ hệ thống; muốn đưa vào skill thì nói \"đồng bộ skill Playbook\".";
    if (!o.dry || o.send) await sendDaily("🧪 <i>[Chạy thử, không ghi nhật ký]</i>\n\n".slice(0, o.dry ? 100 : 0) + t);
    if (!o.dry) await pb.setJSON("week/morning/" + vn.toISOString().slice(0, 10), { date: vn.toISOString().slice(0, 10), at: Date.now(), dow: 0, sunday: true, pending: pend.length });
    return { ok: true, sunday: true, pending: pend.length };
  }
  const rd = (await readAll(pb, "week/ready/")).sort((a, b) => (a.at || 0) - (b.at || 0));
  // chỉ gửi video đã có bản phân tích của Claude (cần phụ đề gốc); video thiếu phụ đề bị bỏ qua và ghi chú
  let next = null;
  for (const r of rd.filter((x) => !x.sent)) {
    const has = await pb.get("vid/" + r.vid, { type: "json" });
    if (has && has.tom_tat) { next = r; break; }
    if (Date.now() - (r.at || 0) > 6 * 3600 * 1000) { if (!o.dry) { r.sent = true; r.skipped = "Không có bản phân tích của Claude (thiếu phụ đề)"; await pb.setJSON("week/ready/" + r.stamp, r); } }
  }
  const mdate = vn.toISOString().slice(0, 10);
  if (!next) { if (!o.dry || o.send) { await sendDaily(GREET + "🌅 Hôm nay chưa có video mới để phân tích (hàng đợi trống hoặc đang chờ Claude phân tích). Tối nay vẫn có kiến thức của giai đoạn hôm nay."); if (!o.dry) await pb.setJSON("week/morning/" + mdate, { date: mdate, at: Date.now(), dow, empty: true }); } return { ok: true, empty: true }; }
  const card = await pb.get("tg/card/" + next.stamp, { type: "json" });
  const d = await pb.get("vid/" + next.vid, { type: "json" });
  const ls = (arr, n, f) => (Array.isArray(arr) ? arr.slice(0, n).map(f).join("\n") : "");
  let t = GREET + "🌅 <b>Video sáng nay (" + (rd.filter((r) => r.sent).length + 1) + "/" + rd.length + " của tuần)</b>\n🎬 <b>" + esc(next.title) + "</b> <i>(" + esc(next.channel) + ")</i>\n<a href=\"https://www.youtube.com/watch?v=" + next.vid + "\">Xem video gốc</a>";
  if (d && d.tom_tat) {
    t += "\n🧠 <i>Claude phân tích từ phụ đề gốc</i>\n\n<b>Video nói về gì</b>\n" + esc(S(d.tom_tat, 700));
    if (d.giai_doan && STAGES[d.giai_doan]) t += "\n<i>Thuộc giai đoạn: " + esc(STAGES[d.giai_doan]) + "</i>";
    const bl = ls(d.bai_hoc, 5, (x, k) => (k + 1) + ". <b>" + esc(S(x.y, 100)) + "</b>: " + esc(S(x.giai_thich, 220)));
    if (bl) t += "\n\n📚 <b>Bài học chính</b>\n" + bl;
    const sl = ls(d.sai_lam, 3, (x) => "• " + esc(S(x, 200)));
    if (sl) t += "\n\n⚠️ <b>Sai lầm người nói cảnh báo</b>\n" + sl;
    const ap = ls(d.ap_dung, 4, (x) => "• " + esc(S(x, 240)));
    if (ap) t += "\n\n💡 <b>Áp dụng cho LIGHTSOUL</b>\n" + ap;
    if (d.nguoi_noi_ban_gi) t += "\n\n🧐 <b>Người nói bán gì:</b> " + esc(S(d.nguoi_noi_ban_gi, 250));
    if (d.danh_gia) t += "\n<i>Đánh giá: " + esc(S(d.danh_gia, 350)) + "</i>";
    t += "\n\n📘 <a href=\"" + BASE() + "/playbook.html#video=" + next.vid + "\">Mở bản phân tích sâu đầy đủ</a>";
  } else if (card && card.tom) t += "\n\n<b>Tóm tắt (" + esc(card.tomBy) + ")</b>\n" + esc(S(card.tom, 700)) + (card.dg ? "\n<i>Đánh giá: " + esc(S(card.dg, 300)) + "</i>" : "");
  if (o.dry && !o.send) return { ok: true, preview: S(t, 300) };
  if (o.dry) t = "🧪 <i>[Chạy thử, không đánh dấu đã gửi]</i>\n" + t;
  for (const p of splitMsg(t, 3700)) await sendDaily(p);
  // thẻ các ý rút ra, có nút Duyệt/Bỏ (bạn có thể duyệt ngay hoặc để Chủ nhật)
  const rc = await renderCard(next.stamp);
  if (rc) { const sent = await sendDaily(rc.text, rc.kb); if (sent && sent.ok && sent.result && card) { card.messageId = sent.result.message_id; await pb.setJSON("tg/card/" + next.stamp, card); } }
  if (o.dry) return { ok: true, previewSent: next.title };
  next.sent = true; next.sentAt = Date.now();
  await pb.setJSON("week/ready/" + next.stamp, next);
  await pb.setJSON("week/morning/" + mdate, { date: mdate, at: Date.now(), dow, stamp: next.stamp, vid: next.vid, title: next.title });
  return { ok: true, sent: next.title };
}

// ---------- tự tìm kênh mới có chủ đề giống (gợi ý, bạn bấm Thêm mới vào nguồn) ----------
const YT_Q = ["meta ads creative strategy", "facebook ads creative testing ecommerce", "meta ads andromeda creative diversification", "ugc ads hook testing", "scaling facebook ads ecommerce creative", "facebook ads angle persona awareness"];
// LIGHTSOUL sắp bán trên TikTok Shop: mỗi tuần tìm thêm kênh dạy TikTok Shop / quảng cáo TikTok (tiếng Anh và tiếng Việt)
const YT_Q_TT = ["tiktok shop creative strategy", "tiktok shop affiliate creators ugc", "tiktok ads creative hooks ecommerce", "tiktok shop gmv max ads", "tiktok shop scaling brand case study", "bán hàng tiktok shop video ra đơn"];
export async function discoverChannels(opt) {
  const o = opt || {};
  const pb = pbStore();
  const errors = [];
  const known = new Set();
  for (const s of await readAll(pb, "source/")) { if (s.channelId) known.add(s.channelId); const m = /\/channel\/(UC[\w-]{20,})/.exec(String(s.url || "")); if (m) known.add(m[1]); known.add(normCh(s.name)); }
  const prev = await readAll(pb, "chan/cand/");
  for (const c of prev) { known.add(c.channelId); }
  // từ khóa thêm từ các chủ đề hay gặp trong kiến thức đã duyệt
  const items = (await readAll(pb, "item/")).filter((i) => i.status === "approved");
  const tc = {}; for (const i of items) if (i.topic) tc[i.topic] = (tc[i.topic] || 0) + 1;
  const topics = Object.entries(tc).sort((a, b) => b[1] - a[1]).slice(0, 2).map((x) => x[0]);
  // mỗi tuần: 2 từ khóa Meta + 2 từ khóa TikTok (xoay vòng) + 1 từ khóa theo chủ đề bạn duyệt nhiều nhất
  const wk = Math.floor(Date.now() / 6048e5), pick2 = (a) => [a[(wk * 2) % a.length], a[(wk * 2 + 1) % a.length]];
  const qMeta = [...pick2(YT_Q), ...topics.slice(0, 1).map((t) => "meta ads " + t)], qTt = pick2(YT_Q_TT);
  const qs = [...qMeta, ...qTt];
  const hit = {};
  for (const q of qs) {
    const plat = qTt.includes(q) ? "tt" : "meta";
    try {
      const r = await fetch("https://www.youtube.com/results?search_query=" + encodeURIComponent(q) + "&hl=en", { headers: { "User-Agent": "Mozilla/5.0", "Accept-Language": "en-US,en;q=0.9", Cookie: "CONSENT=YES+1; SOCS=CAI" } });
      const h = await r.text();
      const re = /"ownerText":\{"runs":\[\{"text":"((?:[^"\\]|\\.)*)"[\s\S]{0,400}?"browseId":"(UC[\w-]{22})"/g; let m;
      while ((m = re.exec(h))) { const id = m[2]; if (known.has(id) || known.has(normCh(unent(m[1])))) continue; hit[id] = hit[id] || { channelId: id, name: unent(m[1].replace(/\\u0026/g, "&").replace(/\\"/g, '"')), hits: 0, meta: 0, tt: 0 }; hit[id].hits++; hit[id][plat]++; }
    } catch (e) { errors.push(q + ": " + e.message); }
  }
  // 4 kênh hay gặp nhất khi tìm Meta + 4 kênh hay gặp nhất khi tìm TikTok
  const all = Object.values(hit), top = (k) => all.filter((c) => c[k] > 0).sort((a, b) => b[k] - a[k] || b.hits - a.hits).slice(0, 4);
  const cands = [...new Set([...top("meta"), ...top("tt")])];
  // video 3 tháng gần nhất của từng kênh (RSS, lỗi thì đọc trang kênh)
  for (const c of cands) {
    try {
      const vids = (await fetchVideos({ url: "https://www.youtube.com/channel/" + c.channelId, channelId: c.channelId, cidv: 2 }, pb)).filter((v) => Date.parse(v.published || "") > Date.now() - 90 * 864e5);
      c.recent = vids.slice(0, 8).map((v) => ({ id: v.id, title: v.title, published: (v.published || "").slice(0, 10) }));
    } catch (e) { c.recent = []; errors.push(c.name + ": " + e.message); }
  }
  const usable = cands.filter((c) => c.recent && c.recent.length >= 1);
  let scored = [];
  if (usable.length) {
    const prompt = "Bạn chọn kênh YouTube để học làm quảng cáo cho thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp; bán ở Việt Nam qua Facebook, Shopee và sắp triển khai TikTok Shop; người xem là chủ shop). Bộ tiêu chí rút ra từ các kênh chủ shop đã duyệt nhiều (Adam Taylor, Brando Monetti, Alessio Cordeddu, Blue Sense Digital). Chấm từng kênh theo 5 tiêu chí, chỉ dựa vào tên kênh và tiêu đề + ngày đăng video dưới đây:\n" +
      "1. dung_trong_tam (0-3): phần lớn video về creative quảng cáo Meta HOẶC TikTok / TikTok Shop (hook, angle, format, test, iteration, video bán hàng, creator/affiliate).\n" +
      "2. nguoi_lam_that (0-2): người chạy hoặc làm ad cho brand bán sản phẩm, có ví dụ ad thật và số liệu thật.\n" +
      "3. day_cach_lam (0-2): có quy trình, công thức, hướng dẫn từng bước; không chỉ kể chuyện, nêu ý kiến hay tin tức.\n" +
      "4. hop_lightsoul (0-2): sản phẩm vật lý giá vừa phải bán qua video/ảnh (decor, quà tặng, đồ gia dụng, làm đẹp...); không phải dịch vụ, SaaS, khoá học, coaching.\n" +
      "5. dang_deu (0-1): có video trong 30 ngày gần đây.\n" +
      "Trừ điểm (ghi vào bi_quan): video ngắn/clip/tin tức thương hiệu, tiêu đề đầy emoji; chủ yếu khoe số tiền chi hoặc doanh thu; mẹo vùng xám (trang giả, lách chính sách); chủ yếu bán khoá học hoặc nói về nghề nghiệp.\n" +
      "Trả về JSON {\"kenh\":[{\"channelId\":\"\",\"nen_tang\":\"Meta | TikTok | Cả hai\",\"dung_trong_tam\":0,\"nguoi_lam_that\":0,\"day_cach_lam\":0,\"hop_lightsoul\":0,\"dang_deu\":0,\"ly_do\":\"1 câu tiếng Việt\",\"bi_quan\":\"rủi ro nếu có, hoặc rỗng\"}]}.\n\n" + JSON.stringify(usable.map((c) => ({ channelId: c.channelId, ten: c.name, so_lan_xuat_hien_trong_tim_kiem: c.hits, video_gan_day: c.recent.map((v) => v.published + " " + v.title) })));
    const rv = await claudeCall(prompt, 4000);
    if (rv.ok && rv.data && Array.isArray(rv.data.kenh)) scored = rv.data.kenh; else errors.push("Claude chấm kênh: " + (rv.why || "kết quả rỗng"));
  }
  const out = [];
  for (const c of usable) {
    const sc = scored.find((x) => x.channelId === c.channelId);
    if (!sc) continue;
    const cap = (v, m) => Math.max(0, Math.min(m, Number(v) || 0));
    const parts = [cap(sc.dung_trong_tam, 3), cap(sc.nguoi_lam_that, 2), cap(sc.day_cach_lam, 2), cap(sc.hop_lightsoul, 2), cap(sc.dang_deu, 1)];
    const total = Math.round(parts.reduce((x, y) => x + y, 0) * 10) / 10;
    if (total < 7) continue;
    const rec = { channelId: c.channelId, name: S(c.name, 80), url: "https://www.youtube.com/channel/" + c.channelId, score: total, parts, platform: S(sc.nen_tang, 20), why: S(sc.ly_do, 240), risk: S(sc.bi_quan, 200), recent: c.recent, hits: c.hits, status: "moi", at: Date.now() };
    await pb.setJSON("chan/cand/" + c.channelId, rec); out.push(rec);
  }
  if (!o.quiet) {
    if (out.length) {
      await sendTg("🧭 <b>Kênh mới gợi ý cho bạn (" + out.length + ")</b>\nTìm theo chủ đề creative Meta Ads và TikTok Shop, Claude chấm theo 5 tiêu chí (trọng tâm 3, người làm thật 2, dạy cách làm 2, hợp LIGHTSOUL 2, đăng đều 1). Kênh nào hợp, bấm Thêm; kênh được thêm sẽ lấy 8 video gần nhất trong 3 tháng và vào lịch quét tuần sau.\n\n" + out.map((c, k) => (k + 1) + ". <a href=\"" + c.url + "\">" + esc(c.name) + "</a> · " + (c.platform ? esc(c.platform) + " · " : "") + c.score + "/10 (" + c.parts.join("+") + ") · " + c.recent.length + " video trong 3 tháng\n   " + esc(c.why) + (c.risk ? "\n   <i>Lưu ý: " + esc(c.risk) + "</i>" : "")).join("\n\n"),
        out.map((c, k) => [{ text: "➕ Thêm " + S(c.name, 28), callback_data: "ch:" + c.channelId }, { text: "Bỏ " + (k + 1), callback_data: "cx:" + c.channelId }]));
    } else await sendTg("🧭 Tuần này chưa tìm được kênh mới đủ tốt để gợi ý." + (errors.length ? "\n⚠️ " + errors.slice(0, 3).map(esc).join("; ") : ""));
  }
  return { searched: qs, found: cands.length, suggested: out.map((c) => ({ name: c.name, score: c.score })), errors };
}
export async function decideCandidate(channelId, add) {
  const pb = pbStore();
  const c = await pb.get("chan/cand/" + S(channelId, 40), { type: "json" });
  if (!c) return null;
  if (add && c.status !== "da_them") {
    const id = uid("src_");
    await pb.setJSON("source/" + id, { id, name: c.name, url: c.url, kind: "channel", active: true, createdAt: Date.now(), channelId: c.channelId, auto: true });
  }
  c.status = add ? "da_them" : "bo"; c.decidedAt = Date.now();
  await pb.setJSON("chan/cand/" + c.channelId, c);
  return c;
}

export async function sendDigest(opt) {
  if (opt && opt.part === "morning") return sendMorning(opt);
  const op = opt || {};
  const text = await buildDigest(op);
  const parts = splitMsg(GREET + text, 3700);
  let r = null;
  for (const p of parts) { r = await sendDaily(p); if (!r || !r.ok) return r; }
  if (!op.dry) {
    // ghi nhật ký "đã gửi tin tối" để trang Hôm nay tự đánh dấu ✓
    const vn = new Date(Date.now() + 7 * 3600 * 1000), date = vn.toISOString().slice(0, 10);
    await pbStore().setJSON("week/evening/" + date, { date, at: Date.now(), dow: vn.getUTCDay(), stage: op._stage || "" }).catch(() => null);
  }
  return r;
}

// ---------- kết nối Telegram ----------
export async function tgSetup() {
  if (!tok()) return { error: "Chưa cài biến TELEGRAM_BOT_TOKEN trên Netlify (tạo bot ở @BotFather, dán token vào Netlify rồi đăng lại trang)" };
  const me = await tg("getMe", {});
  if (!me.ok) return { error: "Token Telegram không đúng: " + (me.description || "") };
  const url = (process.env.URL || BASE()) + "/.netlify/functions/tg-webhook";
  const wh = await tg("setWebhook", { url, secret_token: tgSecret(), allowed_updates: ["message", "callback_query"] });
  if (!wh.ok) return { error: "Không đặt được webhook: " + (wh.description || "") };
  const code = crypto.randomBytes(4).toString("hex");
  await pbStore().setJSON("tg/code", { code, exp: Date.now() + 20 * 60000 });
  return { bot: me.result.username, code, link: "https://t.me/" + me.result.username + "?start=" + code };
}
export async function autoStatus() {
  const pb = pbStore();
  const chat = await pb.get("tg/chat", { type: "json" });
  return { telegramToken: !!tok(), gemini: !!process.env.GEMINI_API_KEY, claude: !!process.env.ANTHROPIC_API_KEY, chat: !!(process.env.TELEGRAM_CHAT_ID || (chat && chat.id)), chatName: chat && chat.name || "", lastScan: await pb.get("tg/lastscan", { type: "json" }), queue: Object.keys((await pb.get("tg/queue", { type: "json" })) || {}).length };
}
