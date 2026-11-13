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
export async function sendTg(text, buttons) {
  const id = await chatId();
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
const parseJson = (t) => { const s = String(t).replace(/^```(?:json)?/i, "").replace(/```\s*$/, "").trim(); return JSON.parse(s); };

// ---------- RSS YouTube ----------
async function resolveFeed(src, pb) {
  const u = String(src.url || "");
  const pl = /[?&]list=([A-Za-z0-9_-]+)/.exec(u);
  if (pl) return "https://www.youtube.com/feeds/videos.xml?playlist_id=" + pl[1];
  const ch = /\/channel\/(UC[\w-]{20,})/.exec(u);
  if (ch) return "https://www.youtube.com/feeds/videos.xml?channel_id=" + ch[1];
  if (src.channelId) return "https://www.youtube.com/feeds/videos.xml?channel_id=" + src.channelId;
  const r = await fetch(u.split("?")[0], { headers: { "User-Agent": "Mozilla/5.0", "Accept-Language": "en-US,en;q=0.9" } });
  const h = await r.text();
  const c = /"channelId":"(UC[\w-]{20,})"/.exec(h) || /"externalId":"(UC[\w-]{20,})"/.exec(h) || /channel\/(UC[\w-]{20,})/.exec(h);
  if (!c) throw new Error("Không đọc được mã kênh từ link (thử dán link dạng youtube.com/channel/UC...)");
  src.channelId = c[1];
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

// ---------- quét nguồn, chuyển video mới sang hàm học nền ----------
export async function scanSources(opt) {
  const o = opt || {};
  const pb = pbStore();
  const sources = (await readAll(pb, "source/")).filter((s) => s.active !== false);
  const seen = new Set((await pb.get("seen", { type: "json" })) || []);
  const queue = (await pb.get("tg/queue", { type: "json" })) || {};
  const cutoff = Date.now() - 30 * 864e5;
  const found = [], errors = [];
  for (const s of sources) {
    try {
      const feed = await resolveFeed(s, pb);
      const r = await fetch(feed);
      if (!r.ok) throw new Error("RSS trả về " + r.status);
      for (const v of parseFeed(await r.text())) {
        if (seen.has(v.id) || (queue[v.id] || 0) >= 2) continue;
        const t = Date.parse(v.published || "");
        if (t && t < cutoff) continue;
        found.push(Object.assign({ source: s.name }, v));
      }
    } catch (e) { errors.push((s.name || s.url) + ": " + e.message); }
  }
  found.sort((a, b) => Date.parse(b.published) - Date.parse(a.published));
  const pick = found.slice(0, o.max || 5);
  let triggered = false;
  if (pick.length && !o.dry) {
    for (const v of pick) queue[v.id] = (queue[v.id] || 0) + 1;
    await pb.setJSON("tg/queue", queue);
    try {
      const url = (process.env.URL || BASE()) + "/.netlify/functions/pb-learn-background";
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ videos: pick }) });
      triggered = r.status === 202 || r.ok;
      if (!triggered) errors.push("Không gọi được hàm học nền (mã " + r.status + ")");
    } catch (e) { errors.push("Không gọi được hàm học nền: " + e.message); }
  }
  await pb.setJSON("tg/lastscan", { at: Date.now(), sources: sources.length, found: found.length, picked: pick.length, errors: errors.slice(0, 8) });
  if (!o.quiet) {
    const head = pick.length
      ? "🔎 <b>Quét kênh hằng tuần</b>: " + found.length + " video mới trên " + sources.length + " nguồn. Đang học " + pick.length + " video" + (found.length > pick.length ? " (còn " + (found.length - pick.length) + " video để tuần sau)" : "") + ":\n" + pick.map((v) => "• " + esc(v.title) + " <i>(" + esc(v.channel || v.source) + ")</i>").join("\n") + "\nKiến thức mới học xong sẽ gửi về đây để bạn duyệt."
      : "🔎 Quét kênh hằng tuần: không có video mới trên " + sources.length + " nguồn.";
    await sendTg(head + (errors.length ? "\n\n⚠️ Lỗi:\n" + errors.map((e) => "• " + esc(e)).join("\n") : ""));
  }
  return { sources: sources.length, found: found.length, picked: pick.map((v) => ({ id: v.id, title: v.title })), triggered, errors };
}

// ---------- học video bằng Gemini (chạy trong hàm nền) ----------
export async function learnVideos(videos) {
  const pb = pbStore();
  let newItems = 0, dups = 0, read = 0; const notes = [];
  for (const v of videos.slice(0, 6)) {
    try {
      const existing = (await readAll(pb, "item/")).filter((i) => ["new", "approved", "duplicate"].includes(i.status)).slice(-150).map((i) => "- " + i.title).join("\n");
      const prompt = "Bạn là chuyên gia quảng cáo Meta/Facebook và creative cho thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp). Xem video YouTube này và rút ra KIẾN THỨC ÁP DỤNG ĐƯỢC về quảng cáo, creative, angle, offer, test, scale, đo lường. Bỏ quảng cáo khóa học, chuyện phiếm.\n" +
        "Trả về JSON đúng dạng {\"tom_tat\":\"2 câu nói video nói về gì\",\"items\":[{\"topic\":\"kỹ năng ngắn gọn 2-4 chữ\",\"title\":\"tên ý một dòng\",\"summary\":\"giải thích 2-3 câu\",\"points\":[\"ý chính 1\",\"ý chính 2\"],\"applyForLightsoul\":\"cách dùng cụ thể cho LIGHTSOUL, hook khẳng định, không bịa số\",\"stage\":\"một trong nghien_cuu|chien_luoc|san_xuat|test|scale|chan_doan|nen|offer\",\"duplicateOf\":\"tiêu đề mục đã có nếu ý này trùng, nếu không thì chuỗi rỗng\"}]}\n" +
        "Tối đa 6 mục, chỉ lấy mục có giá trị thật. Tiếng Việt. Các mục ĐÃ CÓ (đánh dấu duplicateOf nếu trùng ý):\n" + (existing || "(chưa có)");
      const g = await gemini([{ fileData: { fileUri: "https://www.youtube.com/watch?v=" + v.id } }, { text: prompt }], { json: true });
      const data = parseJson(g.text);
      const items = Array.isArray(data.items) ? data.items.slice(0, 6) : [];
      const src = { title: S(v.title, 200), channel: S(v.channel || v.source, 80), url: "https://www.youtube.com/watch?v=" + v.id, date: S((v.published || "").slice(0, 10), 20) };
      const saved = [];
      for (const it of items) {
        if (!it || !it.title) continue;
        const dup = S(it.duplicateOf, 160);
        const item = { id: uid("it_"), topic: S(it.topic, 60) || "Khác", title: S(it.title, 160), summary: S(it.summary, 1200), points: (it.points || []).slice(0, 8).map((p) => S(p, 400)), status: dup ? "duplicate" : "new",
          matchSkill: dup ? "Mục đã có trong Playbook" : "", matchNote: dup ? "Trùng ý với: " + dup : "", applyForLightsoul: S(it.applyForLightsoul, 600), source: src, stage: STAGES[it.stage] ? it.stage : "", createdAt: Date.now(), decision: "", auto: true };
        await pb.setJSON("item/" + item.id, item);
        saved.push(item); dup ? dups++ : newItems++;
      }
      const seen = (await pb.get("seen", { type: "json" })) || [];
      await pb.setJSON("seen", [...new Set([...seen, v.id])].slice(-3000));
      const q = (await pb.get("tg/queue", { type: "json" })) || {}; delete q[v.id]; await pb.setJSON("tg/queue", q);
      read++;
      const fresh = saved.filter((x) => x.status === "new");
      await sendTg("🎬 <b>" + esc(v.title) + "</b> <i>(" + esc(src.channel) + ")</i>\n" + esc(S(data.tom_tat, 400)) + "\n→ " + fresh.length + " kiến thức mới" + (saved.length - fresh.length ? ", " + (saved.length - fresh.length) + " trùng" : "") + (fresh.length ? ". Duyệt từng mục bên dưới:" : "."));
      for (const x of fresh) {
        await sendTg("<b>" + esc(x.title) + "</b>\n<i>" + esc(x.topic) + (x.stage ? " · " + esc(STAGES[x.stage]) : "") + "</i>\n" + esc(S(x.summary, 500)) + (x.applyForLightsoul ? "\n\n<b>Áp dụng:</b> " + esc(S(x.applyForLightsoul, 300)) : "") + "\n\n<a href=\"" + BASE() + "/playbook.html#item=" + x.id + "\">Mở trong Playbook</a>",
          [[{ text: "✅ Duyệt", callback_data: "ap:" + x.id }, { text: "🗑 Bỏ", callback_data: "rj:" + x.id }]]);
      }
    } catch (e) {
      notes.push(S(v.title, 60) + ": " + e.message);
      await sendTg("⚠️ Không học được video <b>" + esc(v.title) + "</b>: " + esc(S(e.message, 300)) + "\nSẽ thử lại ở lần quét sau (tối đa 2 lần).");
    }
  }
  const run = { id: uid("run_"), at: Date.now(), videos: read, newItems, duplicates: dups, note: "Tự động (hằng tuần). " + notes.join("; ").slice(0, 600), by: "Tự động" };
  await pb.setJSON("run/" + run.id, run);
  return run;
}

// ---------- duyệt từ Telegram ----------
export async function decideItem(id, status) {
  const pb = pbStore();
  const it = await pb.get("item/" + S(id, 80), { type: "json" });
  if (!it) return null;
  it.status = status; it.decision = "Telegram"; it.decidedAt = Date.now();
  await pb.setJSON("item/" + it.id, it);
  return it;
}

// ---------- tóm tắt hằng ngày ----------
export async function buildDigest(opt) {
  const pb = pbStore();
  const items = await readAll(pb, "item/");
  const approved = items.filter((i) => i.status === "approved").sort((a, b) => (a.decidedAt || a.createdAt || 0) - (b.decidedAt || b.createdAt || 0));
  const pending = items.filter((i) => i.status === "new");
  let ledger = (await pb.get("tg/learned", { type: "json" })) || [];
  let pool = approved.filter((i) => !ledger.includes(i.id));
  if (!pool.length && approved.length) { ledger = []; pool = approved; }
  const topics = new Set(), pick = [];
  for (const i of pool) { if (pick.length >= 3) break; if (topics.has(i.topic) && pool.length > 6) continue; topics.add(i.topic); pick.push(i); }
  for (const i of pool) { if (pick.length >= 3) break; if (!pick.includes(i)) pick.push(i); }
  const stageName = (i) => (i.stage && STAGES[i.stage]) || "";
  const where = (i) => "📍 <a href=\"" + BASE() + "/playbook.html#item=" + i.id + "\">Playbook → Playbook đã duyệt → " + esc(i.topic || "Khác") + (stageName(i) ? " (giai đoạn: " + esc(stageName(i)) + ")" : "") + "</a>";
  let body = "";
  if (pick.length) {
    let ai = "";
    try {
      const g = await gemini([{ text: "Viết bản tóm tắt học hằng ngày bằng tiếng Việt, ngắn gọn (tối đa 900 ký tự), giọng thân thiện, cho chủ shop đèn trang trí LIGHTSOUL. Với MỖI mục dưới đây viết 1 dòng 'vì sao đáng nhớ' và 1 việc nhỏ làm được trong hôm nay. Không dùng markdown, không bịa số liệu. Đánh số 1., 2., 3. đúng thứ tự mục.\n" + JSON.stringify(pick.map((i) => ({ tieu_de: i.title, tom_tat: i.summary, diem: i.points, ap_dung: i.applyForLightsoul }))) }]);
      ai = g.text.trim();
    } catch (e) { ai = ""; }
    if (!ai) ai = pick.map((i, k) => (k + 1) + ". " + i.title + ": " + S(i.summary, 200)).join("\n");
    body = "☀️ <b>Hôm nay học " + pick.length + " điều</b>\n\n" + esc(ai) + "\n\n<b>Xem ở đâu:</b>\n" + pick.map((i, k) => (k + 1) + ". " + where(i)).join("\n");
    ledger = [...ledger, ...pick.map((i) => i.id)];
    if (!opt || !opt.dry) await pb.setJSON("tg/learned", ledger.slice(-500));
  } else {
    body = "☀️ <b>Chưa có kiến thức đã duyệt để ôn hôm nay.</b>" + (pending.length ? "\nCó " + pending.length + " mục đang chờ bạn duyệt." : "");
  }
  if (pending.length && pick.length) body += "\n\n📥 Còn " + pending.length + " mục đang chờ bạn duyệt: <a href=\"" + BASE() + "/playbook.html#tab=new\">mở danh sách</a>";
  return body;
}
export async function sendDigest(opt) {
  const text = await buildDigest(opt);
  return sendTg(text);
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
  return { telegramToken: !!tok(), gemini: !!process.env.GEMINI_API_KEY, chat: !!(process.env.TELEGRAM_CHAT_ID || (chat && chat.id)), chatName: chat && chat.name || "", lastScan: await pb.get("tg/lastscan", { type: "json" }), queue: Object.keys((await pb.get("tg/queue", { type: "json" })) || {}).length };
}
