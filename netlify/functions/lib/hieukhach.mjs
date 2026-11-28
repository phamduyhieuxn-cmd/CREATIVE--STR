// Nghiên cứu thị trường & hiểu khách hàng: quét Threads, TikTok, Instagram (thị trường Việt Nam)
// cho một từ khóa qua ScrapeCreators, xếp bài theo tương tác, đề xuất từ khóa liên quan và đo chi phí.
// Không phụ thuộc Netlify: hieu-khach-background.mjs gọi runScan(), chạy thử bằng node được.

const BASE = "https://api.scrapecreators.com";
export const TARGET = { threads: 15, tiktok: 10, instagram: 10 };
export const USD_PER_CREDIT = 47 / 25000; // gói Freelance: $47 / 25.000 credit (giá công bố 10/2026)
const MAX_CREDITS = 35; // trần mỗi lượt quét (khoảng 12 cho bài + tối đa 20 cho bình luận)
const COMMENT_POSTS = { tiktok: 10, threads: 5, instagram: 5 }; // số bài lấy bình luận mỗi nền tảng
const COMMENTS_PER_POST = 15;

const VI = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi;
export const isVietnamese = (s) => ((s || "").match(VI) || []).length >= 2;
export const fold = (s) => String(s || "").replace(/đ/g, "d").replace(/Đ/g, "D").normalize("NFD").replace(/[̀-ͯ]/g, "");
const words = (s) => String(s || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

const STOP = new Set(words(`và của cho các những có là được này đó một với trong khi thì mà như nào hay hoặc cũng rất đã sẽ bị để từ ra vào
  lên nhiều gần đây bạn mình họ sao vậy thế nhé ạ à ơi chỉ còn hơn nữa không chưa em anh chị shop inbox link giá mua ib ở luôn nha nhaa`).map(fold));
const GENERIC_TAGS = new Set(["fyp", "foryou", "foryoupage", "xuhuong", "xuhuongtiktok", "viral", "trending", "trend", "capcut", "tiktok",
  "reels", "reel", "explore", "fypシ", "tiktokshop", "muataitiktokshop", "review", "unboxing", "videoviral", "xh", "fypage"]);

// ---------- gọi API, ghi nhật ký chi phí ----------
function makeClient(key, log, budget) {
  return async function sc(src, path, params) {
    if (budget.used >= MAX_CREDITS) { log.push({ src, q: params.query, skipped: "hết trần " + MAX_CREDITS + " credit" }); return null; }
    const url = BASE + path + "?" + new URLSearchParams(params);
    const t0 = Date.now();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await fetch(url, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(60000) });
        const j = await r.json().catch(() => ({}));
        if ((r.status === 429 || r.status >= 500) && attempt === 0) { await new Promise((z) => setTimeout(z, 2500)); continue; }
        const charged = Number(j.credits_charged ?? (r.ok ? 1 : 0)) || 0;
        budget.used += charged;
        if (j.credits_remaining != null) budget.remaining = j.credits_remaining;
        const entry = { src, q: params.query, page: params.page || params.cursor || 1, ms: Date.now() - t0, charged, ok: r.ok };
        if (!r.ok) { entry.err = String(j.message || j.error || "HTTP " + r.status).slice(0, 160); log.push(entry); return null; }
        log.push(entry);
        return { j, entry };
      } catch (e) {
        if (attempt === 1) { log.push({ src, q: params.query, ms: Date.now() - t0, charged: 0, ok: false, err: String(e.message || e).slice(0, 160) }); return null; }
      }
    }
    return null;
  };
}

// ---------- chuẩn hóa từng nguồn ----------
const toDate = (v) => {
  if (v == null || v === "") return null;
  const n = Number(v);
  const d = Number.isFinite(n) ? new Date(n * (n < 1e12 ? 1000 : 1)) : new Date(v);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
};

function threadsItems(j, q) {
  return (j.posts || []).map((p) => {
    const user = (p.user && p.user.username) || "";
    const text = (p.caption && typeof p.caption === "object" ? p.caption.text : p.caption) || p.text || "";
    const likes = Number(p.like_count) || 0;
    const comments = Number((p.text_post_app_info || {}).direct_reply_count) || 0;
    return { id: "th_" + (p.code || p.pk || p.id), url: user && p.code ? `https://www.threads.com/@${user}/post/${p.code}` : (p.permalink || ""),
      author: user, text, date: toDate(p.taken_at), likes, comments, views: null, shares: null, eng: likes + comments, q };
  });
}
function tiktokItems(j, q) {
  return (j.search_item_list || j.data || []).map((e) => {
    const a = e.aweme_info || e; const s = a.statistics || {};
    const user = (a.author && a.author.unique_id) || "";
    const likes = Number(s.digg_count) || 0, comments = Number(s.comment_count) || 0;
    return { id: "tt_" + a.aweme_id, url: a.url || (user ? `https://www.tiktok.com/@${user}/video/${a.aweme_id}` : ""), author: user, text: a.desc || "",
      date: toDate(a.create_time), likes, comments, views: Number(s.play_count) || null, shares: Number(s.share_count) || 0, eng: likes + comments, region: a.region, q,
      tags: (a.text_extra || []).map((t) => t && t.hashtag_name).filter(Boolean) };
  });
}
function instaItems(j, q) {
  return (j.reels || j.items || []).map((r) => {
    const likes = Number(r.like_count) || 0, comments = Number(r.comment_count) || 0;
    const owner = r.owner || {};
    return { id: "ig_" + (r.shortcode || r.id), url: r.url || (r.shortcode ? `https://www.instagram.com/reel/${r.shortcode}/` : ""), author: owner.username || "",
      text: typeof r.caption === "object" ? (r.caption && r.caption.text) || "" : r.caption || "", date: toDate(r.taken_at), likes, comments,
      views: Number(r.video_view_count || r.video_play_count) || null, shares: null, eng: likes + comments, q };
  });
}

// ---------- lọc: đúng từ khóa + thị trường VN + thời gian ----------
const hashtags = (it) => [...(it.tags || []), ...((it.text || "").match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.slice(1))].map((h) => fold(h.toLowerCase()));
// Bài phải nhắc đúng từ khóa (đúng dấu, hoặc cả câu viết không dấu) hoặc có hashtag chứa từ khóa viết liền.
// Chặn kiểu "khổ qua tết" lọt vào "quà tết" vì máy tìm không dấu "qua tet".
function mentions(it, queries) {
  const t = (it.text || "").toLowerCase(); const tags = hashtags(it);
  return queries.some((q) => {
    q = String(q || "").toLowerCase(); if (!q) return false;
    if (t.includes(q)) return true;
    const joined = fold(q).replace(/\s+/g, "");
    return joined.length >= 4 && tags.some((h) => h.includes(joined));
  });
}
function keep(src, it, since, keyword) {
  if (since && (!it.date || it.date < since)) return false;
  if (!mentions(it, [it.q, keyword])) return false;
  if (src === "tiktok") return it.region ? it.region === "VN" : isVietnamese(it.text);
  return isVietnamese(it.text);
}

// ---------- đề xuất từ khóa liên quan (không dùng AI: đếm cụm từ và hashtag trong bài đã quét) ----------
export function relatedKeywords(keyword, items, limit = 10) {
  const kw = words(fold(keyword)); const kwJoined = kw.join("");
  const phrase = new Map(); const tags = new Map();
  const bump = (m, k, label, id) => { const e = m.get(k) || { label, ids: new Set() }; e.ids.add(id); m.set(k, e); };
  for (const it of items) {
    const raw = words((it.text || "").replace(/#[\p{L}\p{N}_]+/gu, " ")); const f = raw.map(fold);
    for (let i = 0; i + kw.length <= f.length; i++) {
      if (kw.some((w, k) => f[i + k] !== w)) continue;
      // Từ tiếng Việt thường gồm 2 tiếng ("cảm biến"), nên ưu tiên nối thêm 2 tiếng; chỉ nối 1 tiếng khi tiếng sau là chữ thừa/hết câu.
      const ok = (w) => w && !STOP.has(fold(w)) && !/^\d+$/.test(w) && w.length >= 2;
      const a = raw[i + kw.length], b = raw[i + kw.length + 1];
      const n = ok(a) ? (ok(b) ? 2 : 1) : 0;
      if (n) { const label = raw.slice(i, i + kw.length + n).join(" "); bump(phrase, fold(label), label, it.id); }
    }
    const hs = new Set([...(it.tags || []), ...((it.text.match(/#[\p{L}\p{N}_]+/gu) || []).map((h) => h.slice(1)))].map((h) => h.toLowerCase()));
    for (const h of hs) {
      const fh = fold(h);
      if (GENERIC_TAGS.has(fh) || fh === kwJoined || fh.length < 4) continue;
      if (fh.startsWith(kwJoined) || kw.every((w) => fh.includes(w))) bump(tags, fh, "#" + h, it.id);
    }
  }
  const rank = (m) => [...m.values()].filter((e) => e.ids.size >= 2).sort((a, b) => b.ids.size - a.ids.size).map((e) => ({ keyword: e.label, posts: e.ids.size }));
  const p = rank(phrase).filter((e) => fold(e.keyword) !== fold(keyword));
  return [...p.slice(0, Math.ceil(limit * 0.6)), ...rank(tags)].slice(0, limit);
}

function threadsPairs(keyword, items, limit = 2) {
  const kw = fold(keyword).toLowerCase(); const m = new Map();
  for (const it of items) {
    const w = words((it.text || "").replace(/#[\p{L}\p{N}_]+/gu, " ")); const seenHere = new Set();
    for (let i = 0; i + 1 < w.length; i++) {
      const a = w[i], b = w[i + 1];
      if ([a, b].some((x) => STOP.has(fold(x)) || /^\d+$/.test(x) || x.length < 2)) continue;
      const pair = a + " " + b, f = fold(pair);
      if (f === kw || kw.includes(f) || !(pair.match(VI) || []).length || seenHere.has(f)) continue;
      seenHere.add(f); const e = m.get(f) || { pair, n: 0 }; e.n++; m.set(f, e);
    }
  }
  return [...m.values()].filter((e) => e.n >= 2).sort((a, b) => b.n - a.n).slice(0, limit).map((e) => e.pair);
}

// ---------- tách lời người bán khỏi lời khách ----------
// Người bán: chủ bài trả lời, hoặc chữ có dấu hiệu bán hàng (inbox, order, link sàn, giá kiểu 199k, zalo, số điện thoại...).
const SELLER_TEXT = /(inbox|\bib\b|\bdm\b|direct|order|oder|đặt hàng|dat hang|chốt đơn|chot don|s\.shopee|shopee\.vn|shope\.ee|lazada|tiktok ?shop|link (ở|o|trong|tại) bio|link bio|freeship|free ship|ship (cod|toàn quốc|toan quoc|tận nơi)|#sponsoredcontent|zalo|hotline|sđt|\b0\d{2}[ .]?\d{3}[ .]?\d{3,4}\b|\b\d{2,4} ?k\b|\d{2,3}\.000|giá (chỉ|sỉ|lẻ|tận xưởng)|sỉ lẻ|nhận sỉ|xưởng sản xuất)/i;
const SELLER_HANDLE = /(shop|store|decor|official|offical|order|house|mall|xuong|xưởng|giadung|kho|sale)/i;
export function sellerReason(text, handle) {
  const m = String(text || "").match(SELLER_TEXT);
  if (m) return "chữ bán hàng: " + m[0].trim();
  if (SELLER_HANDLE.test(handle || "")) return "tên tài khoản giống shop";
  return null;
}

// ---------- bình luận ----------
// Bình luận chặt hơn bài: khách hay viết "ib mình giá", "giá bao nhiêu" khi muốn mua, đó là lời khách, không phải người bán.
const COMMENT_SELLER = /(s\.shopee|shopee\.vn|shope\.ee|lazada|https?:\/\/|zalo|hotline|\b0\d{2}[ .]?\d{3}[ .]?\d{3,4}\b|shop mình|bên mình (có|bán|nhận)|ghé shop|inbox shop|ib shop|nhận sỉ|giá sỉ|#sponsoredcontent)/i;
const onlyMentions = (t) => !String(t || "").replace(/@[\w.]+/g, "").replace(/[\p{P}\p{S}\s]/gu, "").length;
function commentItems(src, j, post) {
  let raw = [];
  if (src === "tiktok") raw = (j.comments || []).map((c) => ({ text: c.text, likes: c.digg_count, author: (c.user || {}).unique_id, date: toDate(c.create_time), replies: c.reply_comment_total }));
  if (src === "threads") raw = (j.comments || []).map((c) => ({ text: (c.caption && c.caption.text) || c.text, likes: c.like_count, author: (c.user || {}).username, date: toDate(c.taken_at), replies: (c.text_post_app_info || {}).direct_reply_count }));
  if (src === "instagram") raw = (j.comments || j.data || []).map((c) => ({ text: c.text, likes: c.comment_like_count ?? c.like_count, author: (c.user || {}).username, date: toDate(c.created_at), replies: c.child_comment_count }));
  return raw.filter((c) => c.text && !onlyMentions(c.text)).map((c) => {
    const owner = c.author && post.author && c.author.toLowerCase() === post.author.toLowerCase();
    const m = owner ? null : String(c.text).match(COMMENT_SELLER);
    const why = owner ? "chủ bài trả lời" : m ? "chữ bán hàng: " + m[0].trim() : null;
    return { text: String(c.text).replace(/\s+/g, " ").slice(0, 300), likes: Number(c.likes) || 0, replies: Number(c.replies) || 0, author: c.author || "", date: c.date, seller: !!why, why: why || undefined };
  }).sort((a, b) => b.likes - a.likes).slice(0, COMMENTS_PER_POST);
}
const COMMENT_PATH = { tiktok: "/v1/tiktok/video/comments", threads: "/v1/threads/post", instagram: "/v2/instagram/post/comments" };

// ---------- một lượt quét ----------
const DATE_POSTED = { 30: "this-month", 90: "last-3-months", 180: "last-6-months" };

export async function runScan({ key, keyword, days = 90, onProgress = () => {} }) {
  if (!key) throw new Error("Chưa có SCRAPECREATORS_API_KEY trên Netlify");
  keyword = String(keyword || "").trim().replace(/\s+/g, " ").slice(0, 60);
  if (!keyword) throw new Error("Chưa nhập từ khóa");
  const started = Date.now();
  const log = []; const budget = { used: 0, remaining: null };
  const sc = makeClient(key, log, budget);
  const since = days ? new Date(Date.now() - days * 864e5).toISOString().slice(0, 10) : null;
  const pool = { threads: new Map(), tiktok: new Map(), instagram: new Map() };
  const seen = { threads: 0, tiktok: 0, instagram: 0 };
  const add = (src, list) => { for (const it of list) { seen[src]++; if (keep(src, it, since, keyword) && !pool[src].has(it.id)) pool[src].set(it.id, it); } };
  const tt = { query: "", region: "VN", trim: "true", sort_by: "relevance" };
  if (DATE_POSTED[days]) tt.date_posted = DATE_POSTED[days];
  const folded = fold(keyword) !== keyword ? fold(keyword) : null;
  const short = keyword.split(" ").length <= 2; // Threads chỉ trả kết quả với từ khóa 1-2 chữ

  // Vòng 1: từ khóa chính (+ bản không dấu cho TikTok, Instagram)
  onProgress("Đang quét từ khóa chính trên 3 nền tảng...");
  const r1 = [];
  if (short) r1.push(sc("threads", "/v1/threads/search", { query: keyword }).then((r) => r && add("threads", threadsItems(r.j, keyword))));
  for (const q of [keyword, folded].filter(Boolean)) {
    r1.push(sc("tiktok", "/v1/tiktok/search/keyword", { ...tt, query: q }).then((r) => r && add("tiktok", tiktokItems(r.j, q))));
    r1.push(sc("instagram", "/v2/instagram/reels/search", { query: q }).then((r) => r && add("instagram", instaItems(r.j, q))));
  }
  await Promise.all(r1);

  // Đề xuất từ khóa liên quan từ chính các bài vừa quét
  const all = [...pool.threads.values(), ...pool.tiktok.values(), ...pool.instagram.values()];
  const related = relatedKeywords(keyword, all);

  // Vòng 2: nền tảng nào chưa đủ số bài thì quét thêm bằng 2 từ khóa liên quan
  const need = (src) => pool[src].size < TARGET[src];
  const rel = related.map((r) => r.keyword.replace(/^#/, "")).slice(0, 2);
  const r2 = [];
  // Threads không có trang 2 và chỉ nhận từ khóa 2 chữ: tìm thêm bằng cụm 2 chữ hay đi cùng từ khóa trong bài Threads vừa quét.
  if (need("threads")) for (const q of threadsPairs(keyword, [...pool.threads.values()]))
    r2.push(sc("threads", "/v1/threads/search", { query: q }).then((r) => r && add("threads", threadsItems(r.j, q))));
  if (need("tiktok")) for (const q of rel) r2.push(sc("tiktok", "/v1/tiktok/search/keyword", { ...tt, query: q }).then((r) => r && add("tiktok", tiktokItems(r.j, q))));
  if (need("instagram")) for (const q of rel) r2.push(sc("instagram", "/v2/instagram/reels/search", { query: q }).then((r) => r && add("instagram", instaItems(r.j, q))));
  if (r2.length) { onProgress("Quét thêm bằng từ khóa liên quan: " + rel.join(", ")); await Promise.all(r2); }

  // Vòng 3: vẫn thiếu thì lấy trang 2 của từ khóa chính
  const r3 = [];
  if (need("tiktok")) r3.push(sc("tiktok", "/v1/tiktok/search/keyword", { ...tt, query: keyword, cursor: "30" }).then((r) => r && add("tiktok", tiktokItems(r.j, keyword))));
  if (need("instagram")) r3.push(sc("instagram", "/v2/instagram/reels/search", { query: keyword, page: "2" }).then((r) => r && add("instagram", instaItems(r.j, keyword))));
  if (r3.length) { onProgress("Lấy thêm trang 2..."); await Promise.all(r3); }

  const top = (src) => [...pool[src].values()].sort((a, b) => b.eng - a.eng || (b.views || 0) - (a.views || 0)).slice(0, TARGET[src])
    .map(({ tags, region, ...it }) => {
      const why = sellerReason(it.text, it.author);
      return { ...it, text: it.text.replace(/\s+/g, " ").slice(0, 280), seller: !!why, why: why || undefined, cmts: [] };
    });
  const out = { threads: top("threads"), tiktok: top("tiktok"), instagram: top("instagram") };

  // Vòng 4: lấy bình luận của các bài nhiều bình luận nhất (lời khách nằm ở đây)
  onProgress("Đang lấy bình luận...");
  const jobs = [];
  for (const src of ["tiktok", "threads", "instagram"]) {
    const picks = [...out[src]].filter((p) => p.comments >= 2 && p.url).sort((a, b) => b.comments - a.comments).slice(0, COMMENT_POSTS[src]);
    for (const p of picks) jobs.push([src, p]);
  }
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < jobs.length) {
      const [src, p] = jobs[i++];
      const params = { url: p.url }; if (src === "tiktok") params.trim = "true";
      const r = await sc(src, COMMENT_PATH[src], params);
      if (r) { r.entry.kind = "bình luận"; p.cmts = commentItems(src, r.j, p); }
    }
  }));
  // Lời khách nổi bật: bình luận (và bài) không phải của người bán, nhiều tim nhất
  // Chỉ giữ câu có ít nhất 4 chữ thật (bỏ hashtag, @, emoji). Bài đăng chỉ lấy từ Threads: caption TikTok/Instagram thường là của người làm nội dung.
  const realWords = (t) => words(String(t || "").replace(/[#@][\p{L}\p{N}_.]+/gu, " ")).filter((w) => !/^\d+$/.test(w)).length;
  const voices = [];
  for (const src of ["threads", "tiktok", "instagram"]) for (const p of out[src]) {
    if (src === "threads" && !p.seller && realWords(p.text) >= 4) voices.push({ src, kind: "bài", text: p.text, likes: p.likes, author: p.author, url: p.url });
    for (const c of p.cmts) if (!c.seller && realWords(c.text) >= 4) voices.push({ src, kind: "bình luận", text: c.text, likes: c.likes, author: c.author, url: p.url, on: p.text.slice(0, 80) });
  }
  voices.sort((a, b) => b.likes - a.likes);
  const bySrc = (src) => log.filter((l) => l.src === src);
  const cost = {
    credits: budget.used, usd: +(budget.used * USD_PER_CREDIT).toFixed(4), remaining: budget.remaining,
    scans_left: budget.remaining != null && budget.used ? Math.floor(budget.remaining / budget.used) : null,
    seconds: Math.round((Date.now() - started) / 1000), calls: log.length,
    per_source: Object.fromEntries(["threads", "tiktok", "instagram"].map((s) => [s, {
      calls: bySrc(s).length, credits: bySrc(s).reduce((a, l) => a + (l.charged || 0), 0), fetched: seen[s], kept_vn: pool[s].size,
      comment_calls: bySrc(s).filter((l) => l.kind).length, comment_credits: bySrc(s).filter((l) => l.kind).reduce((a, l) => a + (l.charged || 0), 0),
      comments: out[s].reduce((a, p) => a + p.cmts.length, 0), customer_comments: out[s].reduce((a, p) => a + p.cmts.filter((c) => !c.seller).length, 0),
      seller_posts: out[s].filter((p) => p.seller).length,
    }])),
  };
  return { keyword, days, related, ...out, voices: voices.slice(0, 40), cost, log };
}
