import { getStore } from "@netlify/blobs";
import { scanSources, sendDigest, sendTg, tgSetup, autoStatus, triggerSysRebuild, rebuildSystem, backfillEvidence, decideCandidate, fcTranscript, tg, chatId } from "./lib/pb.mjs";
import { startArticle, articleId, startRun, stopRun, runStatus, addNotes, getTranscript, putArticle } from "./lib/article.mjs";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

// ===== Nhận diện video trùng: mã video gốc TikTok/Kalodata (dự phòng: caption + thời lượng) =====
const vidOf = (e) => String((e && e.vid) || ((/video\/detail\?id=(\d{8,})/.exec((e && e.source) || "") || /tiktok\.com\/@[^/]*\/video\/(\d{8,})/.exec((e && e.source) || "") || [])[1]) || "");
const normTxt = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/[^a-z0-9]+/g, "");
const isKaloAd = (e) => /^ad_[a-z0-9]+_(b|sp\d)_\d+_/.test(String((e && e.id) || ""));
// caption lấy từ tên mục "Thương hiệu #3 - caption..." ; chỉ dùng khi caption đủ dài để tránh nhận nhầm
const capKey = (e) => { const c = normTxt(String((e && e.title) || "").split(" - ").slice(1).join(" - ")).slice(0, 50); return c.length >= 15 && Number(e.duration) > 0 ? c + "|" + Math.round(Number(e.duration)) : ""; };
// bản gốc của một nhóm trùng: đã có phần Claude > đã chép lời > lưu sớm nhất
const rankEntry = (e) => (e.mechBy === "Claude" ? 4 : 0) + (e.analysis && e.analysis.pending ? 0 : 2) + (e.audio && e.audio.transcript && e.audio.transcript.length ? 1 : 0);
const pickCanon = (arr) => arr.slice().sort((a, c) => rankEntry(c) - rankEntry(a) || (a.savedAt || 0) - (c.savedAt || 0))[0];
// gom nhóm video trùng trong danh sách mục Kho ad (chỉ mục tạo từ Kalodata)
function dupGroups(ads) {
  const parent = {}; const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const kalo = ads.filter((e) => e && isKaloAd(e) && e.kind !== "own");
  kalo.forEach((e) => { parent[e.id] = e.id; });
  // 1) cùng mã video gốc. 2) caption + thời lượng CHỈ dùng khi mục thiếu mã (hai mục có mã khác nhau không bao giờ gộp theo caption:
  //    caption ở thư mục sản phẩm có lúc lệch hàng so với mã video)
  const byV = {}, byC = {};
  kalo.forEach((e) => { const v = vidOf(e); if (!v) return; if (byV[v]) parent[find(e.id)] = find(byV[v]); else byV[v] = e.id; });
  kalo.forEach((e) => { const k = capKey(e); if (k && vidOf(e) && !byC[k]) byC[k] = e.id; });
  kalo.forEach((e) => { const k = capKey(e); if (!k || vidOf(e)) return; if (byC[k]) parent[find(e.id)] = find(byC[k]); else byC[k] = e.id; });
  const g = {}; kalo.forEach((e) => { (g[find(e.id)] = g[find(e.id)] || []).push(e); });
  return Object.values(g).filter((a) => a.length > 1);
}
// phần phân tích ngắn ghi vào dòng của thư mục Kalodata, lấy từ mục Kho ad đã phân tích
function detailFromEntry(e, title) {
  const a = e.analysis || {}, t = a.tags || {};
  return { title: title || String(e.title || "").slice(0, 120), depth: a.depth || "video", awareness: t.awareness || "", cat: t.format || "", key_factor: a.key_factor || "", layers: {}, audio: !!(e.audio && e.audio.transcript && e.audio.transcript.length), mechanism: (a.mechanism && a.mechanism.sentence) || "", links: [{ label: "Phân tích đầy đủ (Kho ad)", url: "https://creativestr.netlify.app/#ad=" + e.id }] };
}
const adIdOfDetail = (d) => { const m = d && /#ad=([A-Za-z0-9_]+)/.exec(JSON.stringify(d)); return m ? m[1] : ""; };
const dmy = (t) => new Date(t + 7 * 3600000).toISOString().slice(0, 10).split("-").reverse().join("/");

// Mục "6. THAY ĐỔI SO VỚI LẦN QUÉT TRƯỚC" của bản chiến lược: tự dựng từ số liệu sau mỗi lần "Cập nhật top 10"
// và dựng lại mỗi khi phần Claude cho video mới được lưu. Giữ nguyên 5 phần cũ; giữ các dòng "Nhận định Claude:" Claude tự viết.
const S6_RE = /\n*^[ \t]*\**[ \t]*6\.[ \t]*\**[ \t]*THAY ĐỔI SO VỚI LẦN QUÉT TRƯỚC[^\n]*\n?[\s\S]*$/m;
async function buildChangeSection(cur, adsStore) {
  const rd = cur.refreshDiff; if (!rd) return cur.notes || "";
  const col = (n) => (cur.columns || []).indexOf(n);
  const ids = (cur.details || []).map(adIdOfDetail);
  const ents = await Promise.all(ids.map((id) => (id ? adsStore.get(id, { type: "json" }).catch(() => null) : null)));
  const res = await Promise.all(ents.map((e) => (e && e.dupOf ? adsStore.get(e.dupOf, { type: "json" }).catch(() => e) : e)));
  const tg = (e) => { const t = (e && e.mechBy === "Claude" && e.analysis && e.analysis.tags) || null; return t ? { aw: t.awareness || "", fmt: t.format || "", ang: t.angle || "" } : null; };
  const nowTags = (cur.vids || []).map((_, i) => tg(res[i]));
  const prev = rd.prevTop || [];
  const set = (arr, k) => new Set(arr.filter(Boolean).map((x) => String(x[k] || "").trim()).filter(Boolean));
  const L = [];
  L.push("6. THAY ĐỔI SO VỚI LẦN QUÉT TRƯỚC");
  L.push("Lần quét này: " + dmy(rd.at) + (rd.prevAt ? " · lần trước: " + dmy(rd.prevAt) : "") + " · " + (rd.added || []).length + " video mới vào top, " + (rd.dropped || []).length + " video rớt top" + (rd.reused ? ", " + rd.reused + " video mới đã có sẵn trong Kho ad (dùng lại phân tích)" : "") + ".");
  if (rd.prevRev || rd.newRev) L.push("Doanh thu top video: " + (rd.prevRev || "?") + " → " + (rd.newRev || "?") + ".");
  const pending = [];
  (rd.added || []).forEach((a) => {
    const j = (cur.vids || []).indexOf(a.vid); if (j < 0) return;
    const r = (cur.rows || [])[j] || [], t = nowTags[j];
    if (!t) pending.push("#" + (j + 1));
    L.push("• Video mới vào top: #" + (j + 1) + " " + String(r[col("Caption")] || "").slice(0, 60) + " · doanh thu " + (r[col("Doanh thu")] || "?") + (t ? " · " + [t.aw, t.fmt, t.ang].filter(Boolean).join(" · ") : " · chờ Claude phân tích"));
  });
  (rd.dropped || []).forEach((d) => L.push("• Rớt khỏi top: hạng cũ #" + d.rank + " " + String(d.cap || "").slice(0, 60) + (d.rev ? " · doanh thu cũ " + d.rev : "") + (d.aw || d.fmt ? " · " + [d.aw, d.fmt].filter(Boolean).join(" · ") : "")));
  const moved = (rd.moved || []).filter((m) => Math.abs(m.from - m.to) >= 2).slice(0, 6);
  if (moved.length) L.push("Đổi hạng đáng kể: " + moved.map((m) => "#" + m.from + "→#" + m.to).join(", ") + ".");
  const diff = (k, label) => {
    const a = set(prev, k), b = set(nowTags, k);
    const add = [...b].filter((x) => !a.has(x)), gone = [...a].filter((x) => !b.has(x));
    if (add.length) L.push(label + " mới: " + add.slice(0, 5).join("; ") + ".");
    if (gone.length) L.push(label + " không còn trong top: " + gone.slice(0, 5).join("; ") + ".");
  };
  diff("aw", "Tầng nhận thức"); diff("fmt", "Format"); diff("ang", "Angle");
  if (pending.length) L.push("Còn " + pending.length + " video mới chờ Claude phân tích (" + pending.join(", ") + "); mục này tự cập nhật khi phần Claude được lưu.");
  else if ((rd.added || []).length) L.push("Đã phân tích đủ video mới.");
  else L.push("Top không có video mới: chỉ cập nhật số liệu (doanh thu, lượt bán, thứ hạng), không cần phân tích lại.");
  const hist = (cur.refreshLog || []).slice(-4, -1);
  if (hist.length) L.push("Lịch sử cập nhật trước: " + hist.map((h) => dmy(h.at) + " (+" + h.added + "/-" + h.dropped + ")").join(", ") + ".");
  const old = String(cur.notes || "");
  const m = S6_RE.exec(old);
  const keep = m ? (m[0].match(/^[ \t]*Nhận định Claude:[^\n]*$/gm) || []) : [];
  const base = (m ? old.slice(0, m.index) : old).replace(/\n*CẬP NHẬT \d{4}-\d\d-\d\d:[^\n]*$/, "").trimEnd();
  let sec = L.concat(keep.map((x) => x.trim())).join("\n");
  const room = 9000 - base.length - 2; if (sec.length > room) sec = sec.slice(0, Math.max(0, room));
  return (base ? base + "\n\n" : "") + sec;
}
// chỉ mục Kho ad theo mã video và theo caption+thời lượng (luôn trỏ về bản gốc nếu mục là bản trùng)
async function adIndex(adsStore) {
  const { blobs } = await adsStore.list();
  const ads = (await Promise.all(blobs.map((x) => adsStore.get(x.key, { type: "json" }).catch(() => null)))).filter((e) => e && isKaloAd(e) && e.kind !== "own");
  const byId = {}, byV = {}, byC = {};
  ads.forEach((e) => { byId[e.id] = e; });
  const canon = (e) => (e.dupOf && byId[e.dupOf] ? byId[e.dupOf] : e);
  const better = (a, c) => !a || rankEntry(c) > rankEntry(a);
  ads.forEach((e) => { const c = canon(e), v = vidOf(e), k = capKey(e); if (v && better(byV[v], c)) byV[v] = c; if (k && better(byC[k], c)) byC[k] = c; });
  return { byId, byV, byC };
}
// dòng chưa có mục Kho ad mà video đã có sẵn trong Kho ad (cùng mã, hoặc cùng caption + thời lượng): trỏ dòng về mục sẵn có, không tạo mục mới
function linkRows(it, idx) {
  const col = (n) => (it.columns || []).indexOf(n);
  const rows = it.rows || []; let n = 0;
  if (!Array.isArray(it.details)) it.details = new Array(rows.length).fill(null);
  rows.forEach((r, i) => {
    const d = it.details[i];
    if (d && (adIdOfDetail(d) || d.skipped)) return;
    const v = (it.vids || [])[i];
    const k = capKey({ title: "x - " + String(r[col("Caption")] || "").slice(0, 70), duration: r[col("Giây")] });
    const e = v ? idx.byV[v] : (k && idx.byC[k]); // có mã video thì chỉ khớp theo mã
    if (!e) return;
    const title = (d && d.title) || String(e.title || "").slice(0, 120);
    it.details[i] = e.mechBy === "Claude" ? detailFromEntry(e, title) : { title, depth: "quick", pending: true, awareness: "", cat: "", key_factor: "", layers: {}, links: [{ label: "Phân tích đầy đủ (Kho ad)", url: "https://creativestr.netlify.app/#ad=" + e.id }] };
    n++;
  });
  return n;
}
const revNum = (s) => { s = String(s || "").toLowerCase(); const v = parseFloat(s.replace(/[^\d,.]/g, "").replace(/\./g, "").replace(",", ".")) || 0; return v * (/tỉ|ty|b\b/.test(s) ? 1e9 : /tr|m\b/.test(s) ? 1e6 : /k|n\b/.test(s) ? 1e3 : 1); };
const revFmt = (v) => (v >= 1e9 ? (v / 1e9).toFixed(2).replace(".", ",") + " tỉ" : (v / 1e6).toFixed(1).replace(".", ",") + " tr");
async function refreshChangeFor(scans, adsStore, filter) {
  const { blobs } = await scans.list({ prefix: "kalo/" });
  for (const x of blobs) {
    const it = await scans.get(x.key, { type: "json" });
    if (!it || !it.refreshDiff || !filter(it)) continue;
    it.notes = await buildChangeSection(it, adsStore);
    await scans.setJSON("kalo/" + it.id, it);
  }
}

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Chỉ nhận POST" }, 405);

  const pass = process.env.TEAM_PASSWORD;
  if (!pass) return json({ error: "Chưa cài biến TEAM_PASSWORD trên Netlify" }, 500);
  if (req.headers.get("x-team-pass") !== pass) return json({ error: "Sai mật khẩu" }, 401);

  const videos = getStore("videos");

  // Tải một mảnh video lên (mỗi mảnh khoảng 3 MB, body là dữ liệu nhị phân)
  const qs = new URL(req.url).searchParams;
  if (qs.get("bin") === "put" || req.headers.get("x-bin") === "put") {
    try {
      const pick = (q, h) => qs.get(q) || req.headers.get(h);
      const id = pick("id", "x-id");
      const nRaw = pick("n", "x-n"), totalRaw = pick("total", "x-total");
      const n = nRaw == null ? NaN : Number(nRaw);
      const total = totalRaw == null ? NaN : Number(totalRaw);
      if (!id || !(n >= 0) || !(total > 0)) return json({ error: "Thiếu thông tin mảnh video (id=" + id + ", n=" + nRaw + ", total=" + totalRaw + ")" }, 400);
      const buf = await req.arrayBuffer();
      await videos.set(`${id}/${n}`, buf);
      if (n === total - 1) {
        await videos.setJSON(`${id}/meta`, {
          total,
          type: pick("type", "x-type") || "video/mp4",
          size: Number(pick("size", "x-size")) || 0,
        });
      }
      return json({ ok: true });
    } catch (err) {
      return json({ error: "Lỗi lưu video: " + (err && err.message ? err.message : err) }, 500);
    }
  }

  let b;
  try { b = await req.json(); } catch { return json({ error: "Dữ liệu gửi lên không hợp lệ" }, 400); }

  const store = getStore("ads");

  try {
    // ===== Đẩy biến thể từ Bảng ý tưởng lên Trello: mỗi lô = 1 danh sách, mỗi biến thể = 1 thẻ =====
    // - Tên danh sách do người dùng tự đặt lúc tạo. KHÔNG BAO GIỜ đổi tên danh sách trên Trello.
    // - Chỉ cập nhật thẻ do công cụ tạo, và chỉ khi tên + mô tả trên Trello vẫn đúng như lần đẩy trước (đội chưa sửa).
    // - Không sửa thẻ làm tay, không chuyển thẻ sang danh sách khác, không tạo lại thẻ đã xoá.
    // Cần biến môi trường TRELLO_KEY, TRELLO_TOKEN, TRELLO_BOARD_ID.
    if (b.action === "trello_sync" || b.action === "trello_push") {
      const K = String(process.env.TRELLO_KEY || "").trim(), T = String(process.env.TRELLO_TOKEN || "").trim(); let BD = String(process.env.TRELLO_BOARD_ID || "").trim();
      // lọc mã bảng: chấp nhận cả link bảng, "b/xxxx/ten-bang", dấu cách thừa
      { const raw = BD, mm = /(?:^|\/)b\/([A-Za-z0-9]+)/.exec(raw) || /\b([a-f0-9]{24})\b/.exec(raw) || /\b([A-Za-z0-9]{8})\b/.exec(raw); BD = mm ? mm[1] : raw; }
      if (!K || !T || !BD) return json({ error: "Chưa kết nối Trello: cần cài TRELLO_KEY, TRELLO_TOKEN, TRELLO_BOARD_ID trên Netlify" }, 500);
      // tab cũ còn mở sẽ gửi kiểu cũ (tự đổi tên danh sách): từ chối và yêu cầu tải lại
      if (!b.check && b.v !== 2) return json({ error: "Bảng ý tưởng có bản mới, hãy tải lại trang (F5)" }, 409);
      const t0 = Date.now(), listName = String(b.list || "").replace(/\s+/g, " ").trim().slice(0, 300), listId = String(b.listId || "");
      const items = Array.isArray(b.items) ? b.items.slice(0, 10) : [];
      if (!listName && !listId && !b.check) return json({ error: "Chưa đặt tên danh sách Trello" }, 400);
      const au = "key=" + encodeURIComponent(K) + "&token=" + encodeURIComponent(T);
      // GET gửi tham số trên địa chỉ; POST/PUT gửi trong nội dung để mô tả dài không làm địa chỉ quá dài
      const tr = async (method, path, params) => {
        const get = method === "GET", q = get ? Object.entries(params || {}).map(([k, v]) => "&" + encodeURIComponent(k) + "=" + encodeURIComponent(v)).join("") : "";
        const r = await fetch("https://api.trello.com/1" + path + "?" + au + q, {
          method, signal: AbortSignal.timeout(5000),
          ...(get ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(params || {}) }),
        });
        if (!r.ok) { const e = new Error("Trello " + r.status + ": " + (await r.text()).slice(0, 120)); e.status = r.status; throw e; }
        return r.json();
      };
      // mã bảng có thể là mã ngắn trong link (vd hV9IJf3u): đổi sang mã đầy đủ để tạo danh sách và so khớp
      try { const bo = await tr("GET", "/boards/" + encodeURIComponent(BD), { fields: "id,name" }); BD = bo.id || BD; if (b.check) return json({ ok: true, board: bo.name }); } catch (e) { return json({ error: "Không mở được bảng Trello mã '" + BD + "' (kiểm tra TRELLO_BOARD_ID và quyền của token): " + String(e.message || e).slice(0, 160) }, 502); }
      // Danh sách: đã liên kết thì dùng đúng mã đó. Bị đóng hoặc xoá thì dừng và hỏi người dùng, không tự tạo danh sách khác.
      let list = null;
      if (listId) {
        try { list = await tr("GET", "/lists/" + encodeURIComponent(listId), { fields: "name,closed,idBoard" }); }
        catch (e) { if (e.status !== 404 && e.status !== 400) throw e; }
        if (!list || list.idBoard !== BD) return json({ ok: false, reason: "gone", message: "Không tìm thấy danh sách này trên bảng Trello. Hãy đặt tên để tạo danh sách mới." });
        if (list.closed) return json({ ok: false, reason: "closed", message: "Danh sách “" + list.name + "” đã được lưu trữ trên Trello." });
      } else {
        const norm = (x) => String(x || "").normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
        const hits = (await tr("GET", "/boards/" + BD + "/lists", { filter: "all", fields: "name,closed" })).filter((l) => norm(l.name) === norm(listName));
        list = hits.find((l) => !l.closed) || null;
        if (!list && hits.length) return json({ ok: false, reason: "name_archived", message: "Đã có danh sách cùng tên đang được lưu trữ. Hãy mở lại danh sách đó trên Trello, hoặc đặt tên khác." });
        if (!list) list = await tr("POST", "/lists", { name: listName, idBoard: BD, pos: "bottom" });
      }
      // Từng thẻ. Lỗi giữa chừng vẫn trả về các thẻ đã xong để trình duyệt ghi nhớ, tránh tạo trùng.
      const info = {}, eq = (x, y) => String(x || "").replace(/\r\n/g, "\n").trim() === String(y || "").replace(/\r\n/g, "\n").trim();
      let error = "", cards = null;
      try {
        for (const it of items) {
          if (Date.now() - t0 > 6000) break; // chừa thời gian trả lời; phần còn lại trình duyệt gửi tiếp
          const code = String(it.code || "").trim().toUpperCase(); if (!/^(\d+\.)?V\d+$/.test(code) || info[code]) continue;
          const name = String(it.name || code).slice(0, 500), desc = String(it.desc || "").slice(0, 16000);
          const done = (status, c) => { info[code] = { status, id: c.id, name: c.name, desc: c.desc || "" }; };
          if (it.cardId) {
            const path = "/cards/" + encodeURIComponent(String(it.cardId));
            let c = null;
            try { c = await tr("GET", path, { fields: "name,desc,closed" }); } catch (e) { if (e.status !== 404 && e.status !== 400) throw e; }
            if (!c) { info[code] = { status: "gone" }; continue; }
            if (c.closed) { info[code] = { status: "archived" }; continue; }
            if (eq(c.name, name) && eq(c.desc, desc)) { done("same", c); continue; }
            // base = đúng nội dung Trello trả về lần trước; baseSig = dữ liệu kiểu cũ ("tên|mô tả")
            const mine = it.base ? eq(c.name, it.base.name) && eq(c.desc, it.base.desc) : !!it.baseSig && eq(c.name + "|" + (c.desc || ""), it.baseSig);
            if (!mine) { info[code] = { status: "kept" }; continue; }
            done("updated", await tr("PUT", path, { name, desc }));
            continue;
          }
          if (!cards) cards = await tr("GET", "/lists/" + list.id + "/cards", { fields: "name,desc" });
          const re = new RegExp("(^|[^0-9A-Za-z.])" + code.replace(".", "\\.") + "(?![0-9])", "i");
          const found = cards.filter((c) => re.test(c.name));
          const own = found.find((c) => eq(c.name, name) && eq(c.desc, desc)); // thẻ vừa tạo ở lần trước nhưng trình duyệt chưa kịp ghi nhớ
          if (own) { done("same", own); continue; }
          if (found.length) { info[code] = { status: "manual" }; continue; }
          const c = await tr("POST", "/cards", { idList: list.id, name, desc, pos: "bottom" });
          cards.push(c); done("created", c);
        }
      } catch (e) { error = String(e.message || e).slice(0, 160); }
      return json({ ok: true, listId: list.id, list: list.name, info, error });
    }
    if (b.action === "init") {
      const { blobs } = await store.list();
      const ads = (await Promise.all(blobs.map((x) => store.get(x.key, { type: "json" })))).filter(Boolean);
      ads.sort((a, c) => (c.savedAt || 0) - (a.savedAt || 0));
      // rút gọn khung hình để danh sách nhẹ; mở chi tiết sẽ tải đủ
      const light = ads.map((a) => { const { images, ...r } = a; return { ...r, thumbs: (a.thumbs || []).slice(0, 4), _partial: (a.thumbs || []).length > 4 || !!images }; });
      return json({
        key: process.env.GEMINI_API_KEY || "",
        model: process.env.GEMINI_MODEL || "gemini-flash-latest",
        fallback: process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-lite-latest",
        ads: light,
      });
    }
    // tiện ích chỉ cần vài mục (đang chép lời) và khóa Gemini: không tải cả Kho ad (~10 MB mỗi lần, tốn credit Netlify)
    if (b.action === "ads_some") {
      const ids = (Array.isArray(b.ids) ? b.ids : []).slice(0, 200).map(String);
      const got = await Promise.all(ids.map((id) => store.get(id, { type: "json" }).catch(() => null)));
      const ads = got.filter(Boolean).map((a) => {
        if (b.full) return a;
        const { images, thumbs, frames, ...r } = a;
        return { id: r.id, vid: r.vid, mechBy: r.mechBy, dupOf: r.dupOf, dupIds: r.dupIds, hasTranscript: !!(r.audio && ((r.audio.transcript && r.audio.transcript.length) || (Array.isArray(r.audio.transcript) && r.audio.model && r.audio.at))) /* Gemini đã nghe xong mà video không có lời (chỉ nhạc) thì tính là ĐÃ chép, không hẹn chép lại */ };
      });
      // sib: lời đã chép của mục cùng video (cùng thương hiệu + 5 số cuối mã) để tiện ích sao chép, khỏi chép lại bằng Gemini
      let sibAudio;
      if (b.sib && ids.length) {
        const vkey = (id) => String(id).split("_")[1] + "_" + String(id).slice(-5);
        const want = new Set(ids.map(vkey));
        const { blobs } = await store.list();
        const cand = blobs.filter((x) => want.has(vkey(x.key)) && !ids.includes(x.key));
        sibAudio = {};
        for (const e of await Promise.all(cand.map((x) => store.get(x.key, { type: "json" }).catch(() => null)))) {
          if (e && e.audio && e.audio.transcript && e.audio.transcript.length && !sibAudio[vkey(e.id)]) sibAudio[vkey(e.id)] = e.audio;
        }
      }
      return json({ key: process.env.GEMINI_API_KEY || "", model: process.env.GEMINI_MODEL || "gemini-flash-latest", fallback: process.env.GEMINI_FALLBACK_MODEL || "gemini-flash-lite-latest", ads, sibAudio });
    }
    if (b.action === "get") {
      const e = await store.get(String(b.id), { type: "json" });
      return e ? json(e) : json({ error: "Không tìm thấy" }, 404);
    }
    // Kho static: Claude (mẫu nhanh) đọc toàn bộ chữ trên ảnh ad và dịch sang tiếng Việt, lưu vào mục (chu_anh)
    if (b.action === "st_translate") {
      const key = process.env.ANTHROPIC_API_KEY;
      if (!key) return json({ error: "Máy chủ chưa có ANTHROPIC_API_KEY" }, 500);
      const e = await store.get(String(b.id), { type: "json" });
      if (!e) return json({ error: "Không tìm thấy ad" }, 404);
      const ims = ((e.images && e.images.length ? e.images : e.thumbs) || []).slice(0, 6);
      const content = ims.map((im) => { const m = /^data:(image\/[a-z]+);base64,(.+)$/i.exec(String(im.d || "")); return m ? { type: "image", source: { type: "base64", media_type: m[1].toLowerCase(), data: m[2] } } : null; }).filter(Boolean);
      if (!content.length) return json({ error: "Ad chưa có ảnh" }, 400);
      content.push({ type: "text", text: 'Đọc TOÀN BỘ chữ xuất hiện trên các ảnh quảng cáo này (không lấy primary text hay headline ngoài ảnh). Ghi theo thứ tự mắt đọc, từ trên xuống, từ trái sang phải; mỗi cụm chữ một dòng, giữ nguyên ký hiệu như * hay ™. Dịch từng dòng sang tiếng Việt tự nhiên, ngắn gọn; tên thương hiệu và tên sản phẩm giữ nguyên. Chữ đã là tiếng Việt thì vi giống goc. CHỈ trả về JSON, không giải thích: {"anh":[{"so":1,"dong":[{"goc":"chữ gốc","vi":"bản dịch"}]}]}' });
      try {
        const r = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
          body: JSON.stringify({ model: process.env.CLAUDE_FAST_MODEL || "claude-haiku-5-5", max_tokens: 4000, messages: [{ role: "user", content }] }),
          signal: AbortSignal.timeout(24000),
        });
        const j = await r.json();
        if (!r.ok) return json({ error: "Claude báo lỗi: " + String((j.error && j.error.message) || r.status).slice(0, 200) }, 502);
        const txt = (j.content || []).map((c) => c.text || "").join("");
        const a = txt.indexOf("{"), z = txt.lastIndexOf("}");
        const d = JSON.parse(txt.slice(a, z + 1));
        if (!d || !Array.isArray(d.anh) || !d.anh.length) return json({ error: "Claude không đọc được chữ trên ảnh" }, 502);
        e.chu_anh = { at: new Date().toISOString(), by: "Claude", anh: d.anh.slice(0, 10) };
        await store.setJSON(String(e.id), e);
        return json({ ok: true, chu_anh: e.chu_anh });
      } catch (err) { return json({ error: "Không dịch được: " + String(err.message || err).slice(0, 160) }, 502); }
    }
    if (b.action === "put") {
      const e = b.entry;
      if (!e || !e.id || !e.analysis) return json({ error: "Thiếu id hoặc analysis" }, 400);
      delete e._partial;
      e.savedAt = e.savedAt || Date.now();
      if (!e.vid && vidOf(e)) e.vid = vidOf(e);
      await store.setJSON(String(e.id), e);
      // phần Claude cho một video mới vào top vừa được lưu: dựng lại mục "Thay đổi so với lần quét trước" của thương hiệu
      if (e.mechBy === "Claude" && e.vid) {
        try { const scans = getStore({ name: "scans", consistency: "strong" }); await refreshChangeFor(scans, store, (it) => (it.refreshDiff.added || []).some((a) => a.vid === e.vid)); } catch (_) { /* không chặn việc lưu */ }
      }
      return json({ ok: true });
    }
    if (b.action === "del") {
      await store.delete(String(b.id));
      try {
        const { blobs } = await videos.list({ prefix: String(b.id) + "/" });
        await Promise.all(blobs.map((x) => videos.delete(x.key)));
      } catch (_) { /* không có video thì bỏ qua */ }
      return json({ ok: true });
    }
    // Gộp video trùng trong Kho ad: giữ 1 bản gốc, các bản trùng gắn dupOf (KHÔNG xoá dữ liệu nào),
    // dòng của thư mục Kalodata trỏ về bản gốc và dùng chung phần phân tích. dry=true chỉ liệt kê.
    if (b.action === "dedup") {
      const { blobs } = await store.list();
      const ads = (await Promise.all(blobs.map((x) => store.get(x.key, { type: "json" })))).filter((x) => x && x.id !== "bb_library");
      const groups = dupGroups(ads);
      const plan = groups.map((g) => { const c = pickCanon(g); return { canon: c.id, title: String(c.title || "").slice(0, 80), claude: c.mechBy === "Claude", dups: g.filter((x) => x.id !== c.id).map((x) => ({ id: x.id, claude: x.mechBy === "Claude", already: x.dupOf === c.id })) }; });
      const extra = plan.reduce((s, p) => s + p.dups.filter((d) => !d.already).length, 0);
      if (b.dry) return json({ groups: plan, extra });
      const map = {}; let wrote = 0;
      for (const g of groups) {
        const c = pickCanon(g); let ch = false;
        if (!c.vid && vidOf(c)) { c.vid = vidOf(c); ch = true; }
        if (c.dupOf) { delete c.dupOf; ch = true; }
        if (!(c.audio && c.audio.transcript && c.audio.transcript.length)) { const s = g.find((x) => x.audio && x.audio.transcript && x.audio.transcript.length); if (s) { c.audio = s.audio; ch = true; } }
        const ids = g.filter((x) => x.id !== c.id).map((x) => x.id);
        if (JSON.stringify(c.dupIds || []) !== JSON.stringify(ids)) { c.dupIds = ids; ch = true; }
        if (ch) { await store.setJSON(c.id, c); wrote++; }
        for (const d of g) {
          if (d.id === c.id) continue;
          map[d.id] = c;
          if (d.dupOf !== c.id) { d.dupOf = c.id; if (!d.vid && vidOf(d)) d.vid = vidOf(d); await store.setJSON(d.id, d); wrote++; }
        }
      }
      // các dòng thư mục Kalodata đang trỏ tới bản trùng: trỏ về bản gốc; bản gốc đã có phần Claude thì chép phần phân tích ngắn sang
      const scans = getStore({ name: "scans", consistency: "strong" });
      const kl = await scans.list({ prefix: "kalo/" }); let rows = 0;
      for (const x of kl.blobs) {
        const it = await scans.get(x.key, { type: "json" }); if (!it || !Array.isArray(it.details)) continue;
        let ch = false;
        it.details = it.details.map((d) => {
          const id = adIdOfDetail(d); const c = id && map[id]; if (!c) return d;
          ch = true; rows++;
          if (c.mechBy === "Claude" && (!d || d.pending || !d.awareness)) return detailFromEntry(c, d && d.title);
          return JSON.parse(JSON.stringify(d).split("#ad=" + id + '"').join("#ad=" + c.id + '"'));
        });
        if (ch) await scans.setJSON("kalo/" + it.id, it);
      }
      return json({ ok: true, groups: plan.length, merged: Object.keys(map).length, wrote, rows });
    }
    if (b.action === "vmeta") {
      const m = await videos.get(`${String(b.id)}/meta`, { type: "json" });
      return json(m || {});
    }
    if (b.action === "vget") {
      const buf = await videos.get(`${String(b.id)}/${Number(b.n)}`, { type: "arrayBuffer" });
      if (!buf) return json({ error: "Không tìm thấy mảnh video" }, 404);
      return new Response(buf, { status: 200, headers: { "Content-Type": "application/octet-stream" } });
    }
    // ===== Quét đối thủ (Meta Ads Library, Kalodata): hàng đợi việc, kết quả, theo dõi =====
    if (typeof b.action === "string" && /^(scan_|watch_|runner_|kalo_|scout_)/.test(b.action)) {
      const scans = getStore({ name: "scans", consistency: "strong" });
      const now = Date.now();
      const uid = (p) => p + now.toString(36) + Math.random().toString(36).slice(2, 6);
      const readAll = async (prefix) => {
        const { blobs } = await scans.list({ prefix });
        return (await Promise.all(blobs.map((x) => scans.get(x.key, { type: "json" })))).filter(Boolean);
      };
      if (b.action === "scan_create") {
        const j = b.job || {};
        const job = { id: uid("job_"), kind: j.kind || "keywords", title: String(j.title || "Quét mới").slice(0, 120),
          keywords: (j.keywords || []).slice(0, 8).map(String), brand: j.brand ? String(j.brand) : "", pageId: j.pageId ? String(j.pageId) : "", pageLink: j.pageLink ? String(j.pageLink).slice(0, 300) : "",
          country: String(j.country || "VN").toUpperCase().slice(0, 3), max: Math.min(Number(j.max) || 60, 150), top: Math.min(Number(j.top) || 10, 30),
          match: j.match ? String(j.match) : "", brands: Math.min(Number(j.brands) || 0, 5),
          // quét cho Kho static: chỉ lấy ad ảnh và tự đưa N ad mạnh nhất vào kho (máy chạy nền làm)
          media: j.media === "image" ? "image" : "", dest: j.dest === "static" ? "static" : "", importN: Math.min(Number(j.importN) || 0, 20), minDays: Math.min(Number(j.minDays) || 0, 365), onlyWin: j.onlyWin !== false,
          // tìm thương hiệu chạy mạnh (kind discover) và quét ad ảnh của page đã chọn (kind pages)
          perBrand: Math.min(Number(j.perBrand) || 0, 20), fromJob: j.fromJob ? String(j.fromJob).slice(0, 40) : "",
          // lấy cả video (từ 2 biến thể và chạy từ 30 ngày) đưa vào Kho ad
          withVideo: !!j.withVideo, perVideo: Math.min(Number(j.perVideo) || 3, 10),
          // tìm thương hiệu ở nhiều nước một lúc (gộp 1 bảng xếp hạng)
          countries: Array.isArray(j.countries) ? j.countries.slice(0, 5).map((c) => String(c).toUpperCase().slice(0, 2)).filter((c) => /^[A-Z]{2}$/.test(c)) : [],
          pageList: Array.isArray(j.pageList) ? j.pageList.slice(0, 10).map((p) => ({ id: String(p.id || "").replace(/\D/g, "").slice(0, 25), name: String(p.name || "").slice(0, 80), country: /^[A-Z]{2}$/.test(String(p.country || "")) ? String(p.country) : "" })).filter((p) => p.id) : [],
          status: "pending", createdAt: now, createdBy: String(j.by || "").slice(0, 40), watchId: j.watchId || "", kalo: j.kalo ? { type: String(j.kalo.type || "product"), market: String(j.kalo.market || "VN"), keyword: String(j.kalo.keyword || "").slice(0, 80), rows: Math.min(Number(j.kalo.rows) || 20, 60), alt: String(j.kalo.alt || "").slice(0, 80), from: String(j.kalo.from || "").slice(0, 80), newOnly: !!j.kalo.newOnly } : null };
        await scans.setJSON("job/" + job.id, job);
        return json({ ok: true, job });
      }
      if (b.action === "scan_progress") {
        const j = await scans.get("job/" + String(b.id), { type: "json" });
        if (!j) return json({ error: "Không tìm thấy" }, 404);
        j.progress = { step: Number(b.step) || 0, total: Number(b.total) || 0, n: Number(b.n) || 0, of: Number(b.of) || 0, msg: String(b.msg || "").slice(0, 200), at: now };
        await scans.setJSON("job/" + j.id, j);
        return json({ ok: true });
      }
      if (b.action === "scan_list") {
        const jobs = (await readAll("job/")).map((x) => ({ ...x, result: undefined, hasResult: !!x.result, ads: x.result ? x.result.adCount : 0 }));
        jobs.sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0));
        const ping = (await scans.get("runner/ping", { type: "json" })) || {};
        return json({ jobs: jobs.slice(0, 100), runner: ping, now });
      }
      if (b.action === "scan_get") {
        const j = await scans.get("job/" + String(b.id), { type: "json" });
        return j ? json(j) : json({ error: "Không tìm thấy" }, 404);
      }
      if (b.action === "scan_del") { await scans.delete("job/" + String(b.id)); return json({ ok: true }); }
      // Video Meta Ads Library cho Kho ad: máy chạy nền ghi link mp4 (link Facebook hết hạn sau vài ngày), tiện ích Chrome tải lên R2 rồi báo xong
      // ===== Agent Trinh sát đối thủ: máy chạy nền tự quét tối Chủ nhật, máy chủ giữ cài đặt + lịch sử + gửi Telegram =====
      const SCOUT_DEF = { active: true, dow: 0, hour: 21, img: 20, vid: 6, minDays: 30, brands: [],
        ind: { VN: ["đèn ngủ", "decor phòng ngủ", "quà tặng bạn gái"], US: ["night light", "sunset lamp", "gift for her", "bedroom decor"], GB: ["night light", "gift for her"], AU: ["night light", "gift for her"] },
        gen: { countries: ["US"], keywords: ["free shipping", "shop now", "limited time", "sale"] }, newPer: 2, lastRun: 0, runNow: false, status: null };
      const scoutCfg = async () => Object.assign({}, SCOUT_DEF, (await scans.get("scout/cfg", { type: "json" })) || {});
      if (b.action === "scout_get") {
        const cfg = await scoutCfg();
        const runs = (await readAll("scoutrun/")).sort((a, c) => (c.at || 0) - (a.at || 0)).slice(0, 12);
        return json({ cfg, runs });
      }
      if (b.action === "scout_put") {
        const cfg = await scoutCfg(), c = b.cfg || {};
        const cc = (x) => String(x || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 2);
        if (c.active !== undefined) cfg.active = !!c.active;
        if (c.dow !== undefined) cfg.dow = Math.max(0, Math.min(6, Number(c.dow) || 0));
        if (c.hour !== undefined) cfg.hour = Math.max(0, Math.min(23, Number(c.hour) || 0));
        if (c.img !== undefined) cfg.img = Math.max(0, Math.min(60, Number(c.img) || 0));
        if (c.vid !== undefined) cfg.vid = Math.max(0, Math.min(20, Number(c.vid) || 0));
        if (c.newPer !== undefined) cfg.newPer = Math.max(0, Math.min(5, Number(c.newPer) || 0));
        if (Array.isArray(c.brands)) cfg.brands = c.brands.slice(0, 40).map((x) => ({ id: String(x.id || "").replace(/\D/g, "").slice(0, 25), name: String(x.name || "").slice(0, 80), country: cc(x.country) || "US", total: Number(x.total) || 0 })).filter((x) => x.id);
        if (c.ind && typeof c.ind === "object") { cfg.ind = {}; for (const [k, v] of Object.entries(c.ind)) { const kk = cc(k); if (kk && Array.isArray(v)) cfg.ind[kk] = v.map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 4); } }
        if (c.gen && typeof c.gen === "object") cfg.gen = { countries: (c.gen.countries || []).map(cc).filter(Boolean).slice(0, 3), keywords: (c.gen.keywords || []).map((x) => String(x).trim().slice(0, 60)).filter(Boolean).slice(0, 4) };
        if (c.runNow !== undefined) cfg.runNow = !!c.runNow;
        if (c.status !== undefined) cfg.status = c.status ? { at: now, step: String(c.status.step || "").slice(0, 200), running: !!c.status.running, startedAt: Number(c.status.startedAt) || now } : null;
        if (c.lastRun !== undefined) cfg.lastRun = Number(c.lastRun) || 0;
        await scans.setJSON("scout/cfg", cfg);
        return json({ ok: true, cfg });
      }
      // máy chạy nền gửi kết quả 1 lần trinh sát: lưu lịch sử, Claude viết "vì sao đáng học" cho 3 ad mạnh nhất, gửi Telegram kèm ảnh
      if (b.action === "scout_report") {
        const r = b.run || {}, id = uid("sr_");
        const imp = (r.imported || []).slice(0, 80), vids = (r.videos || []).slice(0, 30), nb = (r.newBrands || []).slice(0, 10);
        const top = (r.top || imp.slice(0, 3)).slice(0, 3);
        const ents = (await Promise.all(top.map((x) => store.get(String(x.id), { type: "json" })))).filter(Boolean);
        const pic = (e) => { const d = String(((e.images || [])[0] || (e.thumbs || [])[0] || {}).d || ""); const m = /^data:(image\/[a-z]+);base64,(.+)$/i.exec(d); return m ? { mime: m[1].toLowerCase(), b64: m[2] } : null; };
        // Claude Haiku: một câu vì sao đáng học cho từng ad (nhìn ảnh + chữ)
        let why = {};
        const key = process.env.ANTHROPIC_API_KEY;
        if (key && ents.length) {
          try {
            const content = [];
            ents.forEach((e, i) => { const im = pic(e); if (im) content.push({ type: "image", source: { type: "base64", media_type: im.mime, data: im.b64 } }); content.push({ type: "text", text: "Ad " + (i + 1) + " (id " + e.id + "): " + String(e.title || "").slice(0, 120) + ". " + String((e.fb || {}).rank || "") + ". " + String(e.ptext || "").slice(0, 500) }); });
            content.push({ type: "text", text: "Bạn là chuyên gia quảng cáo Meta, đang chọn ad đối thủ để đội LIGHTSOUL (đèn trang trí, quà tặng) học. Với mỗi ad trên, viết MỘT câu tiếng Việt ngắn (dưới 30 chữ, không gạch ngang dài) nói cái đáng học nhất (hook, cách trình bày, offer, tầng nhận thức) và một gợi ý áp dụng cho đèn LIGHTSOUL. Trả về JSON {\"<id>\":\"câu\"}." });
            const rr = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: process.env.CLAUDE_FAST_MODEL || "claude-haiku-5-5", max_tokens: 2000, messages: [{ role: "user", content }] }), signal: AbortSignal.timeout(20000) });
            const jj = await rr.json(); const txt = (jj.content || []).map((c) => c.text || "").join(""); const a = txt.indexOf("{"), z = txt.lastIndexOf("}");
            if (a >= 0) why = JSON.parse(txt.slice(a, z + 1));
          } catch (e) { why = {}; }
        }
        const run = { id, at: now, from: Number(r.from) || 0, secs: Number(r.secs) || 0, imported: imp, videos: vids, newBrands: nb, followed: (r.followed || []).slice(0, 40), errors: (r.errors || []).slice(0, 10).map((x) => String(x).slice(0, 200)),
          top: top.map((x) => Object.assign({}, x, { why: String(why[x.id] || "").slice(0, 300) })) };
        await scans.setJSON("scoutrun/" + id, run);
        const cfg = await scoutCfg(); cfg.lastRun = now; cfg.runNow = false; cfg.status = null; await scans.setJSON("scout/cfg", cfg);
        // ---- Telegram ----
        const esc = (x) => String(x == null ? "" : x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const site = "https://creativestr.netlify.app/";
        let tgOk = null;
        try {
          const cid = await chatId();
          if (cid) {
            const L = ["🛰 <b>TRINH SÁT ĐỐI THỦ TUẦN NÀY</b>", "",
              "• <b>" + imp.length + " ad ảnh</b> + <b>" + vids.length + " video</b> mới vào kho, từ " + (new Set(imp.map((x) => x.brand).concat(vids.map((x) => x.brand)))).size + " thương hiệu",
              "• " + (run.followed.length) + " thương hiệu đang theo dõi" + (nb.length ? ", <b>" + nb.length + " thương hiệu bài bản mới</b>:" : ", không có thương hiệu mới đạt chuẩn")];
            nb.forEach((x) => L.push("   ◦ " + esc(x.name) + " (" + esc(x.country) + ", " + (x.total || "?") + " ad đang chạy)"));
            if (run.top.length) L.push("", "🏆 <b>" + run.top.length + " ad mạnh nhất</b> (ảnh bên dưới)");
            if (run.errors.length) L.push("", "⚠️ " + run.errors.length + " lỗi nhỏ khi quét, xem chi tiết ở tab Trinh sát.");
            L.push("", "Xem trong <a href=\"" + site + "\">Static → Kho → Chưa phân tích</a>. Thêm thương hiệu mới vào danh sách theo dõi ở tab <b>Trinh sát</b>.");
            await tg("sendMessage", { chat_id: cid, text: L.join("\n"), parse_mode: "HTML", disable_web_page_preview: true });
            // ảnh 3 ad mạnh nhất (gửi kèm file vì ảnh nằm trong kho)
            const fd = new FormData(), media = [];
            run.top.forEach((x, i) => { const e = ents.find((y) => y.id === x.id); const im = e && pic(e); if (!im) return;
              fd.append("p" + i, new Blob([Buffer.from(im.b64, "base64")], { type: im.mime }), "ad" + i + ".jpg");
              media.push({ type: "photo", media: "attach://p" + i, parse_mode: "HTML", caption: ("<b>" + (i + 1) + ". " + esc(x.brand || "") + "</b> · " + esc(x.tier || "") + " · " + (x.days || "?") + " ngày · " + (x.variants || 1) + " biến thể" + (x.why ? "\n💡 " + esc(x.why) : "") + (x.lib ? "\n<a href=\"" + esc(x.lib) + "\">Xem trên Ads Library</a>" : "")).slice(0, 1000) }); });
            if (media.length && process.env.TELEGRAM_BOT_TOKEN) {
              fd.append("chat_id", cid); fd.append("media", JSON.stringify(media));
              const tr = await fetch("https://api.telegram.org/bot" + process.env.TELEGRAM_BOT_TOKEN + "/sendMediaGroup", { method: "POST", body: fd }); tgOk = (await tr.json()).ok;
            } else tgOk = true;
          } else tgOk = false;
        } catch (e) { tgOk = false; }
        run.tg = tgOk; await scans.setJSON("scoutrun/" + id, run);
        return json({ ok: true, id, tg: tgOk });
      }
      if (b.action === "scan_vadd") {
        const id = String(b.id || "").replace(/[^A-Za-z0-9_]/g, "").slice(0, 80), url = String(b.url || "");
        if (!id || !/^https:\/\/[^/]*fbcdn\.net\//.test(url)) return json({ error: "Thiếu mã ad hoặc link video không hợp lệ" }, 400);
        await scans.setJSON("fbvid/" + id, { id, url, at: now, tries: 0 });
        return json({ ok: true });
      }
      if (b.action === "scan_vlist") {
        const items = (await readAll("fbvid/")).filter((x) => x && !x.done && (x.tries || 0) < 3 && now - (x.at || 0) < 6 * 86400000).slice(0, 20);
        return json({ items });
      }
      if (b.action === "scan_vdone") {
        const k = "fbvid/" + String(b.id || "").replace(/[^A-Za-z0-9_]/g, "");
        const it = await scans.get(k, { type: "json" }); if (!it) return json({ ok: true });
        if (b.error){ it.tries = (it.tries || 0) + 1; it.error = String(b.error).slice(0, 200); await scans.setJSON(k, it); }
        else await scans.delete(k);
        return json({ ok: true });
      }
      if (b.action === "scan_claim") {
        await scans.setJSON("runner/ping", { at: now, name: String(b.name || "").slice(0, 40) });
        const pend = (await readAll("job/")).filter((x) => x.status === "pending" && x.kind !== "kalo").sort((a, c) => a.createdAt - c.createdAt)[0];
        // việc kẹt ở trạng thái running quá 40 phút thì cho chạy lại
        const stuck = (await readAll("job/")).find((x) => x.status === "running" && now - (x.startedAt || 0) > 40 * 60000);
        const job = pend || stuck;
        if (!job) return json({ job: null });
        job.status = "running"; job.startedAt = now; job.runner = String(b.name || "");
        await scans.setJSON("job/" + job.id, job);
        return json({ job });
      }
      if (b.action === "scan_done") {
        const j = await scans.get("job/" + String(b.id), { type: "json" });
        if (!j) return json({ error: "Không tìm thấy" }, 404);
        j.status = b.error ? "error" : "done"; j.finishedAt = now; j.error = b.error ? String(b.error).slice(0, 500) : ""; j.log = String(b.log || "").slice(-1500);
        if (b.result) j.result = b.result;
        await scans.setJSON("job/" + j.id, j);
        return json({ ok: true });
      }
      if (b.action === "scan_analysis") {
        const j = await scans.get("job/" + String(b.id), { type: "json" });
        if (!j) return json({ error: "Không tìm thấy" }, 404);
        j.analysis = Object.assign(j.analysis || {}, b.analysis || {});
        await scans.setJSON("job/" + j.id, j);
        return json({ ok: true });
      }
      if (b.action === "runner_ping") { await scans.setJSON("runner/ping", { at: now, name: String(b.name || "").slice(0, 40) }); return json({ ok: true }); }
      if (b.action === "watch_list") return json({ items: (await readAll("watch/")).sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)) });
      if (b.action === "watch_put") {
        const w = b.item || {};
        const item = { id: w.id || uid("w_"), name: String(w.name || "").slice(0, 80), kind: w.kind || "brand", brand: w.brand || "", pageId: w.pageId || "", keywords: (w.keywords || []).map(String).slice(0, 6),
          country: String(w.country || "VN").toUpperCase().slice(0, 3), everyDays: Math.max(1, Number(w.everyDays) || 7), lastRun: w.lastRun || 0, createdAt: w.createdAt || now, active: w.active !== false };
        await scans.setJSON("watch/" + item.id, item);
        return json({ ok: true, item });
      }
      if (b.action === "watch_del") { await scans.delete("watch/" + String(b.id)); return json({ ok: true }); }
      // Kalodata: Claude chạy trên Chrome rồi dán bảng số liệu (JSON) vào đây
      if (b.action === "kalo_put") {
        const k = b.item || {};
        const item = { id: k.id || uid("kalo_"), title: String(k.title || "Kalodata").slice(0, 120), kind: k.kind || "product", market: String(k.market || "VN"), period: String(k.period || ""),
          columns: (k.columns || []).slice(0, 16).map(String), rows: (k.rows || []).slice(0, 300), notes: String(k.notes || "").slice(0, 9000), createdAt: k.createdAt || now, by: String(k.by || "").slice(0, 40),
          brand: String(k.brand || "").slice(0, 80), status: String(k.status || "").slice(0, 20), jobId: String(k.jobId || "").slice(0, 60), shopId: String(k.shopId || "").slice(0, 40), vids: Array.isArray(k.vids) ? k.vids.slice(0, 60).map((v) => String(v || "").slice(0, 30)) : undefined, frames: Array.isArray(k.frames) ? k.frames.slice(0, 60).map((n) => Number(n) || 0) : undefined };
        // thư mục sản phẩm nằm trong thư mục thương hiệu: parent = mã thư mục thương hiệu
        if (k.parent) { item.parent = String(k.parent).slice(0, 80); item.productName = String(k.productName || "").slice(0, 300); item.productRank = Number(k.productRank) || 0; item.productStats = k.productStats && typeof k.productStats === "object" ? { rev: String(k.productStats.rev || "").slice(0, 30), sold: String(k.productStats.sold || "").slice(0, 30), aov: String(k.productStats.aov || "").slice(0, 30) } : undefined; }
        if (k.id) { const old = await scans.get("kalo/" + String(k.id), { type: "json" }); if (old) { item.createdAt = old.createdAt || item.createdAt; if (item.vids === undefined) item.vids = old.vids; if (item.frames === undefined) item.frames = old.frames; if (!Array.isArray(k.details)) k.details = old.details; if (!k.notes && old.notes) item.notes = old.notes; if (old.pipe) item.pipe = old.pipe; for (const f of ["dropped", "refreshedAt", "refreshLog", "shopMeta", "refreshDiff", "autoRefresh", "refreshTriedAt", "productStatsPrev"]) if (old[f] !== undefined) item[f] = old[f]; } }
        // phân tích chi tiết từng dòng (mảng cùng độ dài rows, phần tử null = chưa có)
        if (Array.isArray(k.details) && JSON.stringify(k.details).length < 900000) item.details = k.details.slice(0, 60);
        if (item.refreshDiff) { try { item.notes = await buildChangeSection(item, store); } catch (_) { /* giữ bản chiến lược như Claude gửi */ } }
        await scans.setJSON("kalo/" + item.id, item);
        return json({ ok: true, item });
      }
      // điền (hoặc cập nhật) phân tích chi tiết cho 1 dòng của bảng đã lưu
      if (b.action === "kalo_detail_put") {
        const cur = await scans.get("kalo/" + String(b.id), { type: "json" });
        if (!cur) return json({ error: "Không tìm thấy" }, 404);
        const det = Array.isArray(cur.details) ? cur.details : new Array((cur.rows || []).length).fill(null);
        const idx = Number(b.index);
        if (!(idx >= 0 && idx < det.length)) return json({ error: "Sai số thứ tự dòng" }, 400);
        det[idx] = b.detail ? JSON.parse(JSON.stringify(b.detail)) : null;
        if (JSON.stringify(det).length > 900000) return json({ error: "Dữ liệu quá lớn" }, 400);
        cur.details = det;
        if (cur.refreshDiff) { try { cur.notes = await buildChangeSection(cur, store); } catch (_) { /* giữ nguyên */ } }
        await scans.setJSON("kalo/" + cur.id, cur);
        return json({ ok: true });
      }
      // trước khi tạo mục Kho ad: dòng nào là video đã có trong Kho ad (cùng mã video gốc) thì trỏ về mục sẵn có
      if (b.action === "kalo_link_existing") {
        const cur = await scans.get("kalo/" + String(b.id), { type: "json" });
        if (!cur) return json({ error: "Không tìm thấy" }, 404);
        const linked = linkRows(cur, await adIndex(store));
        if (linked) { if (cur.refreshDiff) cur.notes = await buildChangeSection(cur, store); await scans.setJSON("kalo/" + cur.id, cur); }
        return json({ ok: true, linked });
      }
      // trạng thái quy trình tự động (quét → gắn video → chép lời → chờ Claude) và lỗi, để hiện trên web
      if (b.action === "kalo_pipe") {
        const cur = await scans.get("kalo/" + String(b.id), { type: "json" });
        if (!cur) return json({ error: "Không tìm thấy" }, 404);
        const p = b.pipe || {};
        cur.pipe = { step: String(p.step || "").slice(0, 20), state: String(p.state || "").slice(0, 20), msg: String(p.msg || "").slice(0, 300), errors: Array.isArray(p.errors) ? p.errors.slice(-15).map((x) => String(x).slice(0, 300)) : [], at: now };
        await scans.setJSON("kalo/" + cur.id, cur);
        return json({ ok: true });
      }
      // phân tích tự động bằng Claude API (hàm nền, chạy tối đa 15 phút); quét và chép lời xong thì tiện ích gọi hàm này
      if (b.action === "kalo_analyze") {
        const id = String(b.id || "").slice(0, 80);
        if (!id) return json({ error: "Thiếu mã thư mục" }, 400);
        if (!process.env.ANTHROPIC_API_KEY) return json({ error: "Chưa có ANTHROPIC_API_KEY trên Netlify" }, 400);
        try {
          const r = await fetch((process.env.URL || "https://creativestr.netlify.app") + "/.netlify/functions/kalo-analyze-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ id }) });
          if (!(r.status === 202 || r.ok)) return json({ error: "Không gọi được hàm phân tích (mã " + r.status + ")" }, 500);
        } catch (e) { return json({ error: e.message }, 500); }
        return json({ ok: true, started: true });
      }
      if (b.action === "kalo_list") return json({ items: (await readAll("kalo/")).sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)) });
      if (b.action === "kalo_del") {
        await scans.delete("kalo/" + String(b.id));
        try { const { blobs } = await scans.list({ prefix: "kframes/" + String(b.id) + "/" }); await Promise.all(blobs.map((x) => scans.delete(x.key))); } catch (_) { /* không có khung hình thì bỏ qua */ }
        return json({ ok: true });
      }
      // sửa nhỏ một số trường của thư mục (khung hình, trạng thái, bản chiến lược) mà không đụng phần còn lại
      if (b.action === "kalo_patch") {
        const cur = await scans.get("kalo/" + String(b.id), { type: "json" });
        if (!cur) return json({ error: "Không tìm thấy" }, 404);
        if (Array.isArray(b.frames)) cur.frames = b.frames.slice(0, 60).map((n) => Number(n) || 0);
        if (b.status != null) cur.status = String(b.status).slice(0, 20);
        if (b.notes != null) { cur.notes = String(b.notes).slice(0, 9000); if (cur.refreshDiff) { try { cur.notes = await buildChangeSection(cur, store); } catch (_) { /* giữ nguyên */ } } }
        // tự quét lại theo lịch (mỗi 30 ngày) cho thư mục thương hiệu
        if (b.autoRefresh != null) cur.autoRefresh = !!b.autoRefresh;
        if (b.refreshTriedAt != null) cur.refreshTriedAt = Number(b.refreshTriedAt) || 0;
        // thư mục sản phẩm: chỉ cập nhật doanh số (giữ video và phân tích), lưu lại số cũ để so sánh
        if (cur.parent && b.productStats && typeof b.productStats === "object") {
          const s = b.productStats, o = cur.productStats || {};
          cur.productStatsPrev = { rev: o.rev || "", sold: o.sold || "", aov: o.aov || "", at: o.at || cur.createdAt || 0 };
          cur.productStats = { rev: String(s.rev || o.rev || "").slice(0, 30), sold: String(s.sold || o.sold || "").slice(0, 30), aov: String(s.aov || o.aov || "").slice(0, 30), at: now };
        }
        // thông tin shop lấy từ Kalodata: ảnh, ngành hàng, doanh thu, 3 sản phẩm bán chạy (ảnh nhỏ dạng data URL)
        if (b.shopMeta && typeof b.shopMeta === "object") {
          const m = b.shopMeta;
          cur.shopMeta = {
            at: Number(m.at) || now,
            avatar: String(m.avatar || "").slice(0, 60000),
            rev: String(m.rev || "").slice(0, 30),
            cats: (Array.isArray(m.cats) ? m.cats : []).slice(0, 8).map((x) => String(x).slice(0, 60)),
            products: (Array.isArray(m.products) ? m.products : []).slice(0, 3).map((p) => ({ name: String(p.name || "").slice(0, 100), rev: String(p.rev || "").slice(0, 30), img: String(p.img || "").slice(0, 60000) })),
          };
        }
        await scans.setJSON("kalo/" + cur.id, cur);
        return json({ ok: true });
      }
      // cập nhật thư mục thương hiệu khi top 10 đổi: giữ phân tích + khung hình của video còn trong top, thêm video mới, đưa video rớt xuống "dropped"
      if (b.action === "kalo_refresh_merge") {
        const cur = await scans.get("kalo/" + String(b.id), { type: "json" });
        if (!cur) return json({ error: "Không tìm thấy" }, 404);
        const nv = (Array.isArray(b.vids) ? b.vids : []).slice(0, 60).map((v) => String(v || "").slice(0, 30));
        const nr = (Array.isArray(b.rows) ? b.rows : []).slice(0, 300);
        if (!nv.length || nv.length !== nr.length) return json({ error: "vids và rows không khớp" }, 400);
        // Kalodata đôi khi hiện tiền đô la: không ghi đè số liệu đồng bằng số đô la
        if (nr.some((r) => /^\s*(US)?\$/.test(String((r || [])[1] || "")))) return json({ error: "Kalodata đang hiện tiền đô la ($), không cập nhật để giữ số liệu cũ. Đổi tiền tệ sang VND trên Kalodata rồi chạy lại." }, 400);
        const ov = cur.vids || [], od = cur.details || [], of = cur.frames || [];
        const map = nv.map((v) => (v ? ov.indexOf(v) : -1));
        const details = nv.map((_, j) => (map[j] >= 0 ? od[map[j]] || null : null));
        const frames = nv.map((_, j) => (map[j] >= 0 ? Number(of[map[j]]) || 0 : 0));
        let dropped = Array.isArray(cur.dropped) ? cur.dropped : [];
        // ảnh chụp top cũ (tầng, format, angle từng video) để ghi "Thay đổi so với lần quét trước"
        const colO = (n) => (cur.columns || []).indexOf(n);
        const oIds = od.map(adIdOfDetail);
        const oEnt = await Promise.all(oIds.map((id) => (id ? store.get(id, { type: "json" }).catch(() => null) : null)));
        const oTag = (i) => { const d = od[i] || {}, t = (oEnt[i] && oEnt[i].mechBy === "Claude" && oEnt[i].analysis && oEnt[i].analysis.tags) || {}; return { aw: t.awareness || d.awareness || "", fmt: t.format || d.cat || "", ang: t.angle || "" }; };
        const prevTop = ov.map((v, i) => Object.assign({ vid: v || "", rank: i + 1 }, oTag(i)));
        const prevRev = (cur.rows || []).reduce((s, r) => s + revNum(r[colO("Doanh thu")]), 0);
        // giữ mốc so sánh của lần quét trước đó khi: lần cập nhật trước lỡ ghi bằng đô la, hoặc vừa cập nhật trong 3 ngày
        // (bấm "Cập nhật top 10" lại ngay thì vẫn so với tháng trước, không thành "0 video mới")
        const pd = cur.refreshDiff && cur.refreshDiff.prevTop && ((cur.rows || []).some((r) => /^\s*(US)?\$/.test(String(r[colO("Doanh thu")] || ""))) || now - (cur.refreshDiff.at || 0) < 3 * 86400000) ? cur.refreshDiff : null;
        // video mới vào top nhưng từng rớt top trước đây: lấy lại phân tích cũ
        nv.forEach((v, j) => { if (map[j] >= 0 || !v) return; const k = dropped.findIndex((x) => x.vid === v); if (k >= 0) { if (dropped[k].detail) details[j] = dropped[k].detail; dropped.splice(k, 1); } });
        const keep = new Set(map.filter((i) => i >= 0));
        const dropIdx = [];
        ov.forEach((v, i) => { if (!keep.has(i) && (v || (cur.rows || [])[i])) dropIdx.push(i); });
        for (const i of dropIdx) { const r = (cur.rows || [])[i]; if (!r) continue; dropped.unshift({ vid: ov[i] || "", row: r, detail: od[i] || null, rank: i + 1, at: now }); }
        // chuyển khung hình sang vị trí mới (đọc hết trước, ghi sau để không đè nhau)
        const blobs = {};
        await Promise.all(ov.map(async (_, i) => { if (keep.has(i) && Number(of[i]) > 0) blobs[i] = await scans.get("kframes/" + cur.id + "/" + i, { type: "json" }); }));
        const changed = map.some((o, j) => o >= 0 && o !== j);
        if (changed) {
          await Promise.all(ov.map((_, i) => scans.delete("kframes/" + cur.id + "/" + i).catch(() => {})));
          await Promise.all(map.map((o, j) => (o >= 0 && blobs[o] ? scans.setJSON("kframes/" + cur.id + "/" + j, blobs[o]) : null)));
        } else {
          await Promise.all(dropIdx.map((i) => scans.delete("kframes/" + cur.id + "/" + i).catch(() => {})));
        }
        if (cur.columns && cur.columns.length) cur.rows = nr; else { cur.columns = (b.columns || []).map(String); cur.rows = nr; }
        cur.vids = nv; cur.details = details; cur.frames = frames; cur.dropped = dropped.slice(0, 40);
        if (b.period) cur.period = String(b.period).slice(0, 80);
        const added = nv.map((_, j) => j).filter((j) => map[j] < 0);
        // video mới đã có sẵn trong Kho ad (ở thư mục khác, thư mục sản phẩm, lần quét trước): dùng lại, không tạo mục mới, không phân tích lại
        const before = details.map((d) => !!adIdOfDetail(d));
        let idx = null; try { idx = await adIndex(store); } catch (_) { /* không đọc được Kho ad thì để tiện ích tạo mục */ }
        if (idx) linkRows(cur, idx);
        const reused = added.filter((j) => !before[j] && adIdOfDetail(cur.details[j])).length + added.filter((j) => before[j]).length;
        const pendingNew = added.filter((j) => { const d = cur.details[j]; return !d || d.pending; });
        const prevAt = pd ? pd.prevAt : (cur.refreshedAt || cur.createdAt || 0);
        cur.refreshedAt = now;
        cur.refreshLog = ((cur.refreshLog || []).slice(-9)).concat([{ at: now, added: added.length, dropped: dropIdx.length }]);
        const colN = (n) => (cur.columns || []).indexOf(n);
        cur.refreshDiff = {
          at: now, prevAt, prevTop: pd ? pd.prevTop : prevTop, reused: pd ? (pd.reused || 0) + reused : reused,
          prevRev: pd ? pd.prevRev : (prevRev ? revFmt(prevRev) : ""), newRev: revFmt((cur.rows || []).reduce((s, r) => s + revNum(r[colN("Doanh thu")]), 0)),
          added: added.map((j) => ({ vid: nv[j], rank: j + 1 })),
          dropped: dropIdx.map((i) => ({ vid: ov[i] || "", rank: i + 1, cap: "", rev: "", aw: prevTop[i].aw, fmt: prevTop[i].fmt, ang: prevTop[i].ang })),
          moved: map.map((o, j) => (o >= 0 && o !== j ? { from: o + 1, to: j + 1 } : null)).filter(Boolean),
        };
        // caption và doanh thu cũ của video rớt top lấy từ danh sách dropped vừa ghi
        if (pd) {
          const basis = (pd.prevTop || []).map((x) => x.vid);
          cur.refreshDiff.added = nv.map((v, j) => ({ vid: v, rank: j + 1 })).filter((x) => x.vid && !basis.includes(x.vid));
          cur.refreshDiff.dropped = (pd.prevTop || []).filter((x) => x.vid && !nv.includes(x.vid)).map((x) => ({ vid: x.vid, rank: x.rank, cap: "", rev: "", aw: x.aw, fmt: x.fmt, ang: x.ang }));
          cur.refreshDiff.moved = nv.map((v, j) => { const o = basis.indexOf(v); return o >= 0 && o !== j ? { from: o + 1, to: j + 1 } : null; }).filter(Boolean);
        }
        cur.refreshDiff.dropped.forEach((x) => { const d = cur.dropped.find((y) => y.vid === x.vid && (pd || y.at === now)); if (d && d.row) { x.cap = String(d.row[colO("Caption")] || "").slice(0, 80); x.rev = String(d.row[colO("Doanh thu")] || ""); } });
        cur.refreshDiff.dropped.forEach((x) => { if (/^\s*(US)?\$/.test(x.rev || "")) x.rev = ""; });
        cur.status = pendingNew.length ? "scanned" : (cur.status === "done" ? "done" : "scanned");
        cur.notes = await buildChangeSection(cur, store);
        await scans.setJSON("kalo/" + cur.id, cur);
        return json({ ok: true, added, dropped: dropIdx.length, reused, pendingNew });
      }
      // Tiện ích Chrome nhận việc Kalodata (chỉ loại top video của thương hiệu)
      if (b.action === "kalo_claim") {
        await scans.setJSON("runner/ext", { at: now, name: String(b.name || "").slice(0, 40) });
        const all = await readAll("job/");
        const pend = all.filter((x) => x.kind === "kalo" && x.status === "pending" && x.kalo && (x.kalo.type === "brandvideo" || x.kalo.type === "discover")).sort((a, c) => a.createdAt - c.createdAt)[0];
        const stuck = all.find((x) => x.kind === "kalo" && x.status === "running" && x.kalo && (x.kalo.type === "brandvideo" || x.kalo.type === "discover") && now - (x.startedAt || 0) > 30 * 60000);
        const job = pend || stuck;
        if (!job) return json({ job: null });
        job.status = "running"; job.startedAt = now; job.runner = "ext:" + String(b.name || "");
        await scans.setJSON("job/" + job.id, job);
        return json({ job });
      }
      // lịch quét tự động hằng tuần (tiện ích đọc và chạy): thêm đối thủ mới theo từ khóa + cập nhật các kênh đã quét
      // 2 lịch theo giờ Việt Nam: đối thủ mới (mặc định 20h thứ Hai hằng tuần), cập nhật kênh đã quét (mặc định 20h ngày cuối tháng)
      const AUTO_DEF = { onNew: false, day: 1, hour: 20, keywords: [], market: "VN", newPerWeek: 1, onRefresh: false, refreshHour: 20, maxRefresh: 10, refreshDays: 20 };
      if (b.action === "kalo_auto_get") return json({ auto: Object.assign({}, AUTO_DEF, (await scans.get("auto/weekly", { type: "json" })) || {}), now });
      if (b.action === "kalo_auto_put") {
        const old = Object.assign({}, AUTO_DEF, (await scans.get("auto/weekly", { type: "json" })) || {});
        const a = b.auto || {};
        const cl = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, Math.round(n))) : d; };
        const pick = (k, f) => (a[k] !== undefined ? f(a[k]) : old[k]);
        const auto = {
          onNew: !!pick("onNew", (v) => !!v),
          day: pick("day", (v) => cl(v, 0, 6, 1)),
          hour: pick("hour", (v) => cl(v, 0, 23, 20)),
          keywords: pick("keywords", (v) => (Array.isArray(v) ? v : String(v || "").split(/[,\n]/)).map((s) => String(s).trim().slice(0, 60)).filter(Boolean).slice(0, 10)) || [],
          market: pick("market", (v) => String(v || "VN").toUpperCase().slice(0, 3)) || "VN",
          newPerWeek: pick("newPerWeek", (v) => cl(v, 0, 3, 1)),
          onRefresh: !!pick("onRefresh", (v) => !!v),
          refreshHour: pick("refreshHour", (v) => cl(v, 0, 23, 20)),
          maxRefresh: pick("maxRefresh", (v) => cl(v, 0, 30, 10)),
          refreshDays: pick("refreshDays", (v) => cl(v, 7, 60, 20)),
          kwIdx: pick("kwIdx", (v) => cl(v, 0, 99, 0)) || 0,
          lastNew: pick("lastNew", (v) => Number(v) || 0) || 0,
          lastRefresh: pick("lastRefresh", (v) => Number(v) || 0) || 0,
          monthRefreshed: pick("monthRefreshed", (v) => cl(v, 0, 99, 0)) || 0,
          lastLog: pick("lastLog", (v) => String(v || "").slice(0, 300)) || "",
          at: now,
        };
        // vừa bật công tắc: tính từ bây giờ, không chạy bù lịch đã qua trước khi bật
        if (auto.onNew && !old.onNew) auto.lastNew = now;
        if (auto.onRefresh && !old.onRefresh) auto.lastRefresh = now;
        await scans.setJSON("auto/weekly", auto);
        return json({ ok: true, auto });
      }
      if (b.action === "ext_status") { return json({ ext: (await scans.get("runner/ext", { type: "json" })) || {}, now }); }
      // khung hình của từng video (mảng ảnh data URL), để xem và phân tích
      if (b.action === "kalo_frames_put") {
        const fr = Array.isArray(b.frames) ? b.frames.slice(0, 16).map((f) => ({ t: Number(f.t) || 0, d: String(f.d || "").slice(0, 120000) })) : [];
        if (!b.id || !(Number(b.index) >= 0) || !fr.length) return json({ error: "Thiếu id, index hoặc khung hình" }, 400);
        await scans.setJSON("kframes/" + String(b.id) + "/" + Number(b.index), { frames: fr, duration: Number(b.duration) || 0, at: now });
        return json({ ok: true, n: fr.length });
      }
      if (b.action === "kalo_frames_get") {
        const f = await scans.get("kframes/" + String(b.id) + "/" + Number(b.index), { type: "json" });
        return json(f || { frames: [] });
      }
    }
    // ===== Playbook Meta Ads: kiến thức học từ YouTube, so với skill, chờ duyệt =====
    if (typeof b.action === "string" && b.action.startsWith("playbook_")) {
      const pb = getStore({ name: "playbook", consistency: "strong" });
      const now = Date.now();
      const uid = (p) => p + now.toString(36) + Math.random().toString(36).slice(2, 6);
      const readAll = async (prefix) => {
        const { blobs } = await pb.list({ prefix });
        return (await Promise.all(blobs.map((x) => pb.get(x.key, { type: "json" })))).filter(Boolean);
      };
      const S = (v, n) => String(v == null ? "" : v).slice(0, n);
      const STATUS = ["new", "duplicate", "approved", "rejected"];
      if (b.action === "playbook_auto_status") return json(await autoStatus());
      if (b.action === "playbook_skill_mark") {
        const state = ["applied", "duplicate", "conflict"].includes(b.state) ? b.state : "";
        if (!state) return json({ error: "Trạng thái không hợp lệ" }, 400);
        let n = 0;
        for (const id of (Array.isArray(b.ids) ? b.ids : []).slice(0, 100)) {
          const it = await pb.get("item/" + String(id), { type: "json" });
          if (!it) continue;
          it.skillSync = { state, skill: String(b.skill || "").slice(0, 80), note: String(b.note || "").slice(0, 300), at: Date.now() };
          await pb.setJSON("item/" + it.id, it); n++;
        }
        return json({ ok: true, marked: n });
      }
      if (b.action === "playbook_relearn") {
        const v = b.video || {};
        if (!/^[\w-]{11}$/.test(String(v.id || ""))) return json({ error: "Thiếu mã video" }, 400);
        // mục tự động chưa duyệt của video này được đánh dấu "bỏ" (khôi phục được), mục đã duyệt giữ nguyên
        let replaced = 0;
        for (const i of await readAll("item/")) {
          if (i && i.auto && ["new", "duplicate"].includes(i.status) && String((i.source && i.source.url) || "").includes(v.id)) {
            i.status = "rejected"; i.decision = "Thay bằng bản chạy lại có phụ đề gốc"; await pb.setJSON("item/" + i.id, i); replaced++;
          }
        }
        try {
          const r = await fetch((process.env.URL || "https://creativestr.netlify.app") + "/.netlify/functions/pb-learn-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ videos: [{ id: v.id, title: String(v.title || "").slice(0, 200), channel: String(v.channel || "").slice(0, 80), published: String(v.published || "") }] }) });
          if (!(r.status === 202 || r.ok)) return json({ error: "Không gọi được hàm học nền (mã " + r.status + ")" }, 500);
        } catch (e) { return json({ error: e.message }, 500); }
        return json({ ok: true, replaced });
      }
      if (b.action === "playbook_scan_now") { try { return json(await scanSources({ fast: true, quiet: !!b.quiet, sched: !!b.sched, max: Number(b.max) > 0 ? Math.min(Number(b.max), 10) : undefined })); } catch (e) { return json({ error: e.message }, 500); } }
      if (b.action === "playbook_discover_now") {
        try {
          const r = await fetch((process.env.URL || "https://creativestr.netlify.app") + "/.netlify/functions/pb-discover-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: "{}" });
          if (!(r.status === 202 || r.ok)) return json({ error: "Không gọi được hàm tìm kênh (mã " + r.status + ")" }, 500);
        } catch (e) { return json({ error: e.message }, 500); }
        return json({ ok: true, started: true });
      }
      if (b.action === "playbook_rereview") {
        try {
          const r = await fetch((process.env.URL || "https://creativestr.netlify.app") + "/.netlify/functions/pb-process-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ rereview: true }) });
          if (!(r.status === 202 || r.ok)) return json({ error: "Không gọi được hàm kiểm lại (mã " + r.status + ")" }, 500);
        } catch (e) { return json({ error: e.message }, 500); }
        return json({ ok: true, started: true, last: (await pb.get("sys/lastrereview", { type: "json" })) || null });
      }
      if (b.action === "playbook_tick") {
        const key = S(b.key, 80).replace(/[^0-9A-Za-z_:.-]/g, "");
        if (!key) return json({ error: "Thiếu mục cần đánh dấu" }, 400);
        const cur = (await pb.get("week/ticks", { type: "json" })) || {};
        if (b.done) cur[key] = { by: S(b.by, 40), at: now }; else delete cur[key];
        const keep = Object.entries(cur).sort((a, c) => (c[1].at || 0) - (a[1].at || 0)).slice(0, 400);
        await pb.setJSON("week/ticks", Object.fromEntries(keep));
        return json({ ok: true, ticks: Object.fromEntries(keep) });
      }
      if (b.action === "playbook_cand_decide") { const c = await decideCandidate(S(b.channelId, 40), b.decision === "add"); return c ? json({ ok: true, cand: c }) : json({ error: "Không thấy kênh này" }, 404); }
      if (b.action === "playbook_digest_now") {
        // soạn ở hàm nền vì có Claude ra câu hỏi ôn (hơn 26 giây); bản tin về Telegram sau khoảng 30-60 giây
        const dw = Number.isInteger(b.dow) && b.dow >= 0 && b.dow <= 6 ? b.dow : undefined;
        try {
          const r = await fetch((process.env.URL || "https://creativestr.netlify.app") + "/.netlify/functions/pb-digest-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify(Object.assign(dw != null ? { dow: dw } : {}, b.part === "morning" ? { part: "morning" } : {})) });
          if (!(r.status === 202 || r.ok)) return json({ error: "Không gọi được hàm soạn bản tin (mã " + r.status + ")" }, 500);
        } catch (e) { return json({ error: e.message }, 500); }
        return json({ ok: true, started: true });
      }
      if (b.action === "playbook_tg_setup") { const r = await tgSetup(); return json(r, r.error ? 400 : 200); }
      if (b.action === "playbook_ads_test") { const { sendAdsReport } = await import("./lib/ads.mjs"); const r = await sendAdsReport({ test: true }); return json(r.ok ? { ok: true } : { error: r.error || "Không gửi được" }, r.ok ? 200 : 400); }
      if (b.action === "playbook_notify") { const r = await sendTg(String(b.text || "").slice(0, 3500)); return json(r && r.ok ? { ok: true } : { error: (r && r.description) || "Không gửi được" }, r && r.ok ? 200 : 400); }
      if (b.action === "playbook_tg_test") { const r = await sendTg("✅ Kết nối Telegram hoạt động. Bạn sẽ nhận kiến thức mới và bản tóm tắt tại đây."); return json(r && r.ok ? { ok: true } : { error: (r && r.description) || "Không gửi được" }, r && r.ok ? 200 : 400); }
      // Bài đọc chi tiết của một video (lib/article.mjs): chỉ tải khi mở video đó
      if (b.action === "playbook_article_get") {
        const id = articleId(b.id);
        if (!id) return json({ error: "Mã video không hợp lệ" }, 400);
        const [bai, st] = await Promise.all([pb.get("bai/" + id, { type: "json" }), pb.get("baist/" + id, { type: "json" })]);
        return json({ ok: true, bai, st, now });
      }
      // viết hàng loạt: trang gửi danh sách video, máy chủ tự chạy hết dù đóng trang
      if (b.action === "playbook_article_status") return json(await runStatus());
      // Claude Code viết bài trong phiên làm việc, không gọi Claude API
      if (b.action === "playbook_article_tr") { const r = await getTranscript(b.id); return json(r, r.error ? 502 : 200); }
      if (b.action === "playbook_article_put") { const r = await putArticle(b); return json(r, r.error ? 400 : 200); }
      if (b.action === "playbook_article_note") { const r = await addNotes(b.id, Array.isArray(b.notes) ? b.notes : []); return json(r, r.error ? 404 : 200); }
      if (b.action === "playbook_article_stop") return json(await stopRun());
      if (b.action === "playbook_article_run") { const r = await startRun(Array.isArray(b.videos) ? b.videos : []); return json(r, r.error ? 400 : 200); }
      if (b.action === "playbook_article_make") { const r = await startArticle({ id: b.id, title: b.title, channel: b.channel, force: !!b.force }); return json(r, r.error ? 502 : 200); }
      // Giải thích sâu một phần của video (bấm vào từng phần trong trang đọc): đọc lại đúng đoạn lời thoại gốc
      if (b.action === "playbook_part_deep") {
        const id = S(b.id, 20).replace(/[^\w-]/g, ""), ix = Math.max(0, Math.floor(Number(b.idx) || 0)), ck = "partdeep/" + id + "/" + ix;
        const cached = await pb.get(ck, { type: "json" });
        if (cached && !b.force) return json({ ok: true, d: cached });
        const V = await pb.get("vid/" + id, { type: "json" });
        const P = V && (V.cau_truc || [])[ix];
        if (!P) return json({ error: "Không tìm thấy phần này của video" }, 404);
        const key = process.env.ANTHROPIC_API_KEY;
        if (!key) return json({ error: "Máy chủ chưa có ANTHROPIC_API_KEY" }, 500);
        let tr = await pb.get("tr/" + id, { type: "json" });
        if (!tr || !tr.text) {
          const t = await fcTranscript(id);
          if (!t.ok) return json({ error: "Không lấy được lời thoại gốc: " + t.why }, 502);
          tr = { text: t.text, at: now }; await pb.setJSON("tr/" + id, tr);
        }
        // cắt đúng đoạn theo mốc (mm:ss-mm:ss) trong tên phần, nới 30 giây hai đầu
        const sec = (x) => String(x).split(":").reduce((a, v) => a * 60 + Number(v), 0);
        const m = /(\d{1,2}(?::\d{2}){1,2})\s*[-–]\s*(\d{1,2}(?::\d{2}){1,2})/.exec(String(P.phan || ""));
        const lines = String(tr.text).split("\n");
        let part = lines;
        if (m) { const a = sec(m[1]) - 30, z = sec(m[2]) + 30; part = lines.filter((l) => { const t = /^\[(\d{1,2}(?::\d{2}){1,2})\]/.exec(l); return t && sec(t[1]) >= a && sec(t[1]) <= z; }); if (!part.length) part = lines; }
        const prompt = "Bạn là chuyên gia quảng cáo Meta, giảng lại cho đội LIGHTSOUL (đèn trang trí và quà tặng: Đèn Mây Xoay, Spacelamp) một ĐOẠN trong video YouTube. Chỉ dựa vào LỜI THOẠI GỐC bên dưới (phụ đề tự sinh có thể sai chính tả thuật ngữ, hãy hiểu theo ngữ cảnh), không bịa thêm điều video không nói. Viết tiếng Việt đơn giản, câu ngắn, không dùng gạch ngang dài.\n" +
          "Trả về JSON đúng dạng: {\"giai_thich\":\"3-5 đoạn văn: đoạn này nói gì, lập luận ra sao, vì sao người nói khuyên vậy\",\"chi_tiet\":[\"từng ý, quy tắc, con số cụ thể người nói đưa ra, kèm mốc thời gian (mm:ss)\"],\"vi_du\":[\"ví dụ, câu chuyện, case trong đoạn\"],\"trich\":[{\"t\":\"mm:ss\",\"cau\":\"câu nói gốc ngắn (dưới 25 chữ)\",\"dich\":\"dịch tiếng Việt\"}],\"ap_dung\":[\"việc cụ thể LIGHTSOUL làm được từ đoạn này\"],\"luu_y\":\"điều cần thận trọng hoặc chưa chắc, có thể để trống\"}\n" +
          "Số lượng: chi_tiet 4-8, vi_du 0-3, trich 2-3, ap_dung 2-4.\n\nVideo: " + S(V.tieu_de, 200) + " (" + S(V.kenh, 80) + ")\nPhần cần giảng: " + S(P.phan, 200) + "\nTóm tắt phần này: " + S(P.noi_dung, 1200) + "\n\nLỜI THOẠI GỐC CỦA ĐOẠN:\n" + S(part.join("\n"), 40000);
        try {
          const r = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
            body: JSON.stringify({ model: process.env.CLAUDE_FAST_MODEL || "claude-haiku-5-5", max_tokens: 6000, messages: [{ role: "user", content: prompt }] }),
            signal: AbortSignal.timeout(24000),
          });
          const j = await r.json();
          if (!r.ok) return json({ error: "Claude báo lỗi: " + S((j.error && j.error.message) || r.status, 200) }, 502);
          const txt = (j.content || []).map((c) => c.text || "").join(""), a = txt.indexOf("{"), z = txt.lastIndexOf("}");
          const d = JSON.parse(txt.slice(a, z + 1));
          if (!d || !d.giai_thich) return json({ error: "Claude chưa giải thích được đoạn này, thử lại sau" }, 502);
          d.at = now; d.phan = S(P.phan, 200); d.from = m ? m[1] + "-" + m[2] : "";
          await pb.setJSON(ck, d);
          return json({ ok: true, d });
        } catch (err) { return json({ error: "Chưa giải thích được (" + S(err.message || err, 120) + "). Bấm lại để thử lần nữa." }, 502); }
      }
      if (b.action === "playbook_list") {
        const items = (await readAll("item/")).sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)).slice(0, 600);
        const sources = (await readAll("source/")).sort((a, c) => (a.createdAt || 0) - (c.createdAt || 0));
        const runs = (await readAll("run/")).sort((a, c) => (c.at || 0) - (a.at || 0)).slice(0, 30);
        const seen = (await pb.get("seen", { type: "json" })) || [];
        const deep = {};
        for (const v of await readAll("vid/")) if (v && v.id) deep[v.id] = v;
        const bai = (await pb.list({ prefix: "bai/" })).blobs.map((x) => x.key.slice(4)); // chỉ mã video đã có bài đọc chi tiết
        const system = (await pb.get("system", { type: "json" })) || null;
        const suggest = ((await pb.get("suggest", { type: "json" })) || []).slice(-150);
        const proposeLast = (await pb.get("sys/lastpropose", { type: "json" })) || null;
        const proc = {}, procDraft = {};
        { const { blobs } = await pb.list({ prefix: "proc/" }); for (const x of blobs) { const k = x.key.slice(5); if (k === "last") continue; proc[k] = await pb.get(x.key, { type: "json" }); } }
        { const { blobs } = await pb.list({ prefix: "proc_draft/" }); for (const x of blobs) procDraft[x.key.slice(11)] = await pb.get(x.key, { type: "json" }); }
        const procLast = (await pb.get("proc/last", { type: "json" })) || null;
        const cands = (await readAll("chan/cand/")).filter((c) => c.status === "moi").sort((a, c) => (c.score || 0) - (a.score || 0));
        const ready = (await readAll("week/ready/")).sort((a, c) => (a.at || 0) - (c.at || 0));
        const rereview = (await pb.get("sys/lastrereview", { type: "json" })) || null;
        const weekLog = { rereview, learn: (await pb.get("learn/log", { type: "json" })) || [], lastscan: (await pb.get("tg/lastscan", { type: "json" })) || null, morning: await readAll("week/morning/"), evening: await readAll("week/evening/"), ticks: (await pb.get("week/ticks", { type: "json" })) || {} };
        return json({ items, sources, runs, seen, now, deep, bai, system, suggest, proposeLast, proc, procDraft, procLast, cands, ready, weekLog });
      }
      const WK = (v) => S(v, 12).replace(/[^0-9A-Za-z-]/g, "");
      if (b.action === "playbook_check_get") {
        const wk = WK(b.week);
        return json({ week: wk, checks: (await pb.get("check/" + wk, { type: "json" })) || {} });
      }
      if (b.action === "playbook_check_set") {
        const wk = WK(b.week), id = S(b.id, 60).replace(/[^0-9A-Za-z_|.-]/g, "");
        if (!wk || !id) return json({ error: "Thiếu tuần hoặc mục" }, 400);
        const cur = (await pb.get("check/" + wk, { type: "json" })) || {};
        if (b.done) cur[id] = { by: S(b.by, 40), at: now }; else delete cur[id];
        await pb.setJSON("check/" + wk, cur);
        return json({ ok: true, checks: cur });
      }
      if (b.action === "playbook_suggest_put") {
        const arr = (await pb.get("suggest", { type: "json" })) || [];
        for (const it of (Array.isArray(b.items) ? b.items.slice(0, 20) : [])) {
          const loai = ["nguyen_ly", "cach_lam", "sai_lam", "chi_bao", "lightsoul", "luu_y", "mau_thuan"].includes(it.loai) ? it.loai : "nguyen_ly";
          const id = S(it.id, 60) || uid("sg_");
          if (arr.some((x) => x.id === id)) continue;
          arr.push({ id, stage: S(it.stage, 20), loai, ten: S(it.ten, 160), y: S(it.y, 700), ben_a: S(it.ben_a, 400), ben_b: S(it.ben_b, 400), goi_y: S(it.goi_y, 500), video: S(it.video, 160), status: "pending", at: now });
        }
        await pb.setJSON("suggest", arr.slice(-200));
        return json({ ok: true, n: arr.length });
      }
      if (b.action === "playbook_suggest_decide") {
        const arr = (await pb.get("suggest", { type: "json" })) || [];
        const sg = arr.find((x) => x.id === b.id);
        if (!sg) return json({ error: "Không thấy đề xuất" }, 404);
        const dec = b.decision === "approve" ? "approved" : "rejected";
        if (dec === "approved" && sg.status === "pending") {
          const sys = (await pb.get("system", { type: "json" })) || null;
          if (!sys) return json({ error: "Chưa có bản đồ hệ thống" }, 400);
          if (sg.loai === "mau_thuan") {
            sys.mau_thuan = sys.mau_thuan || [];
            sys.mau_thuan.push({ van_de: sg.ten, ben_a: sg.ben_a, ben_b: sg.ben_b, goi_y: sg.goi_y });
          } else {
            const node = (sys.giai_doan || []).concat(sys.lop_nen || []).find((g) => g.key === sg.stage);
            if (!node) return json({ error: "Không thấy giai đoạn" }, 400);
            const pa = (node.phan_tich = node.phan_tich || {});
            if (sg.loai === "nguyen_ly") { pa.nguyen_ly = pa.nguyen_ly || []; pa.nguyen_ly.push({ ten: sg.ten, y: sg.y }); }
            else { pa[sg.loai] = pa[sg.loai] || []; pa[sg.loai].push(sg.y); }
          }
          if (JSON.stringify(sys).length > 60000) return json({ error: "Bản đồ quá dài" }, 400);
          await pb.setJSON("system", Object.assign({}, sys, { updatedAt: now }));
        }
        if (sg.status === "pending") { sg.status = dec; sg.decidedAt = now; sg.by = S(b.by, 40); }
        await pb.setJSON("suggest", arr);
        return json({ ok: true });
      }
      if (b.action === "playbook_video_put") {
        const v = b.video || {};
        const id = S(v.id, 40).replace(/[^A-Za-z0-9_-]/g, "");
        if (!id) return json({ error: "Thiếu mã video" }, 400);
        const t = JSON.stringify(v);
        if (t.length > 24000) return json({ error: "Phân tích video quá dài" }, 400);
        await pb.setJSON("vid/" + id, Object.assign({}, v, { id, updatedAt: now }));
        return json({ ok: true, id });
      }
      if (b.action === "playbook_system_put") {
        const t = JSON.stringify(b.system || {});
        if (t.length > 150000) return json({ error: "Bản đồ quá dài" }, 400);
        await pb.setJSON("system", Object.assign({}, b.system, { updatedAt: now }));
        return json({ ok: true });
      }
      if (b.action === "playbook_tag") {
        const tags = b.tags && typeof b.tags === "object" ? b.tags : {};
        let n = 0;
        for (const [id, st] of Object.entries(tags)) {
          const it = await pb.get("item/" + S(id, 80), { type: "json" });
          if (!it) continue;
          it.stage = S(st, 20);
          await pb.setJSON("item/" + it.id, it);
          n++;
        }
        return json({ ok: true, tagged: n });
      }
      if (b.action === "playbook_source_put") {
        const s = b.source || {};
        const src = { id: s.id || uid("src_"), name: S(s.name, 80), url: S(s.url, 300), kind: s.kind === "playlist" ? "playlist" : "channel", active: s.active !== false, createdAt: s.createdAt || now };
        if (s.analysis && typeof s.analysis === "object") { const t = JSON.stringify(s.analysis); if (t.length <= 14000) src.analysis = s.analysis; }
        // giữ mã kênh đã tìm được (và dấu "tự thêm") khi sửa nguồn; đổi link thì để lần quét sau tìm lại mã kênh
        { const old = s.id ? await pb.get("source/" + S(s.id, 80), { type: "json" }) : null; if (old && old.url === src.url && /^UC[\w-]{20,}$/.test(old.channelId || "")) { src.channelId = old.channelId; if (old.cidv) src.cidv = old.cidv; } if (old && old.auto) src.auto = true; }
        if (!src.url) return json({ error: "Thiếu link kênh/playlist" }, 400);
        await pb.setJSON("source/" + src.id, src);
        return json({ ok: true, source: src });
      }
      if (b.action === "playbook_source_del") { await pb.delete("source/" + S(b.id, 80)); return json({ ok: true }); }
      if (b.action === "playbook_items_put") {
        const list = Array.isArray(b.items) ? b.items.slice(0, 40) : [];
        const out = [];
        for (const it of list) {
          const item = { id: it.id || uid("it_"), topic: S(it.topic, 60), title: S(it.title, 160), summary: S(it.summary, 1200),
            points: (it.points || []).slice(0, 8).map((p) => S(p, 400)), status: STATUS.includes(it.status) ? it.status : "new",
            matchSkill: S(it.matchSkill, 80), matchNote: S(it.matchNote, 500), applyForLightsoul: S(it.applyForLightsoul, 600),
            source: { title: S(it.source && it.source.title, 200), channel: S(it.source && it.source.channel, 80), url: S(it.source && it.source.url, 300), date: S(it.source && it.source.date, 20) },
            stage: S(it.stage, 20), createdAt: it.createdAt || now, decision: "" };
          await pb.setJSON("item/" + item.id, item);
          out.push(item.id);
        }
        return json({ ok: true, ids: out });
      }
      if (b.action === "playbook_seen_add") {
        const cur = (await pb.get("seen", { type: "json" })) || [];
        const add = (b.ids || []).map((v) => S(v, 40)).filter(Boolean);
        const next = [...new Set([...cur, ...add])].slice(-3000);
        await pb.setJSON("seen", next);
        return json({ ok: true, count: next.length });
      }
      if (b.action === "playbook_set") {
        const it = await pb.get("item/" + S(b.id, 80), { type: "json" });
        if (!it) return json({ error: "Không tìm thấy" }, 404);
        if (STATUS.includes(b.status)) it.status = b.status;
        if (b.note != null) it.decision = S(b.note, 500);
        it.decidedAt = now;
        await pb.setJSON("item/" + it.id, it);
        if (b.status === "approved") await triggerSysRebuild();
        return json({ ok: true, item: it });
      }
      if (b.action === "playbook_set_many") {
        let n = 0;
        for (const id of (Array.isArray(b.ids) ? b.ids : []).slice(0, 200)) {
          const it = await pb.get("item/" + S(id, 80), { type: "json" });
          if (!it || !STATUS.includes(b.status)) continue;
          it.status = b.status; it.decidedAt = now; if (b.note != null) it.decision = S(b.note, 500);
          await pb.setJSON("item/" + it.id, it); n++;
        }
        if (n && b.status === "approved") await triggerSysRebuild();
        return json({ ok: true, changed: n });
      }
      if (b.action === "playbook_process_build") {
        // soạn quy trình ở hàm nền (mỗi giai đoạn một lần gọi Claude); kết quả hiện ở Hệ thống sau 1-3 phút
        const key = S(b.key, 20).replace(/[^a-z_]/g, "");
        try {
          const r = await fetch((process.env.URL || "https://creativestr.netlify.app") + "/.netlify/functions/pb-process-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ keys: key ? [key] : [] }) });
          if (!(r.status === 202 || r.ok)) return json({ error: "Không gọi được hàm soạn quy trình (mã " + r.status + ")" }, 500);
        } catch (e) { return json({ error: e.message }, 500); }
        return json({ ok: true, started: true });
      }
      if (b.action === "playbook_process_put") {
        // sửa tay quy trình một giai đoạn; bản cũ lưu ở proc_prev/<key> để khôi phục
        const key = S(b.key, 20).replace(/[^a-z_]/g, "");
        if (!key || !b.proc || typeof b.proc !== "object" || !Array.isArray(b.proc.buoc)) return json({ error: "Thiếu key hoặc quy trình" }, 400);
        if (JSON.stringify(b.proc).length > 60000) return json({ error: "Quy trình quá dài" }, 400);
        const old = await pb.get("proc/" + key, { type: "json" });
        if (old) await pb.setJSON("proc_prev/" + key, old);
        await pb.setJSON("proc/" + key, Object.assign({}, b.proc, { suaTay: S(b.by, 40), suaLuc: now }));
        return json({ ok: true });
      }
      // Các bản bản đồ để xem thử trước khi chọn: sysvar/<id> = {id, label, note, at, system, proc}
      if (b.action === "playbook_variant_put") {
        const id = S(b.id, 30).replace(/[^a-z0-9_]/g, "");
        if (!id || !b.system || !Array.isArray(b.system.giai_doan)) return json({ error: "Thiếu id hoặc bản đồ" }, 400);
        const v = { id, label: S(b.label, 80), note: S(b.note, 600), at: now, by: S(b.by, 40), system: b.system, proc: b.proc && typeof b.proc === "object" ? b.proc : {} };
        if (JSON.stringify(v).length > 400000) return json({ error: "Bản quá dài" }, 400);
        await pb.setJSON("sysvar/" + id, v);
        return json({ ok: true, id });
      }
      if (b.action === "playbook_variant_list") {
        const { blobs } = await pb.list({ prefix: "sysvar/" });
        const list = [];
        for (const x of blobs) { const v = await pb.get(x.key, { type: "json" }); if (v) list.push({ id: v.id, label: v.label, note: v.note, at: v.at }); }
        list.sort((a, c) => String(a.id).localeCompare(String(c.id)));
        return json({ ok: true, list });
      }
      if (b.action === "playbook_variant_get") {
        const v = await pb.get("sysvar/" + S(b.id, 30).replace(/[^a-z0-9_]/g, ""), { type: "json" });
        if (!v) return json({ error: "Không có bản này" }, 404);
        return json({ ok: true, variant: v });
      }
      if (b.action === "playbook_variant_apply") {
        const id = S(b.id, 30).replace(/[^a-z0-9_]/g, "");
        const v = await pb.get("sysvar/" + id, { type: "json" });
        if (!v) return json({ error: "Không có bản này" }, 404);
        const cur = await pb.get("system", { type: "json" });
        if (cur) await pb.setJSON("system_prev", cur);
        await pb.setJSON("system", Object.assign({}, v.system, { updatedAt: now, appliedVariant: id, appliedBy: S(b.by, 40) }));
        for (const [k0, q] of Object.entries(v.proc || {})) {
          const k = S(k0, 20).replace(/[^a-z_]/g, "");
          if (!k || !q || !Array.isArray(q.buoc)) continue;
          const old = await pb.get("proc/" + k, { type: "json" });
          if (old) await pb.setJSON("proc_prev/" + k, old);
          await pb.setJSON("proc/" + k, Object.assign({}, q, { suaTay: S(b.by, 40) || "variant", suaLuc: now }));
          await pb.delete("proc_draft/" + k);
        }
        return json({ ok: true });
      }
      if (b.action === "playbook_variant_del") {
        await pb.delete("sysvar/" + S(b.id, 30).replace(/[^a-z0-9_]/g, ""));
        return json({ ok: true });
      }
      if (b.action === "playbook_process_decide") {
        const key = S(b.key, 20).replace(/[^a-z_]/g, "");
        const draft = await pb.get("proc_draft/" + key, { type: "json" });
        if (!draft) return json({ error: "Không có bản đề xuất" }, 404);
        if (b.decision === "approve") await pb.setJSON("proc/" + key, Object.assign({}, draft, { duyet: S(b.by, 40), duyetLuc: now }));
        await pb.delete("proc_draft/" + key);
        return json({ ok: true });
      }
      if (b.action === "playbook_system_rebuild") { await triggerSysRebuild(); const lst = await pb.get("sys/last", { type: "json" }); return json({ ok: true, started: true, last: lst || null }); }
      if (b.action === "playbook_evidence_backfill") { const r = await backfillEvidence(); return json({ ok: true, ...r }); }
      if (b.action === "playbook_del") { await pb.delete("item/" + S(b.id, 80)); return json({ ok: true }); }
      if (b.action === "playbook_run_del") { await pb.delete("run/" + S(b.id, 80)); return json({ ok: true }); }
      if (b.action === "playbook_run_put") {
        const r = b.run || {};
        const run = { id: uid("run_"), at: now, videos: Number(r.videos) || 0, newItems: Number(r.newItems) || 0, duplicates: Number(r.duplicates) || 0, note: S(r.note, 800), by: S(r.by, 40) };
        await pb.setJSON("run/" + run.id, run);
        return json({ ok: true, run });
      }
    }
    return json({ error: "Hành động không hợp lệ" }, 400);
  } catch (err) {
    return json({ error: "Lỗi máy chủ: " + (err && err.message ? err.message : err) }, 500);
  }
};
