import { getStore } from "@netlify/blobs";
import { scanSources, sendDigest, sendTg, tgSetup, autoStatus, triggerSysRebuild, rebuildSystem, backfillEvidence, decideCandidate } from "./lib/pb.mjs";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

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
    if (b.action === "get") {
      const e = await store.get(String(b.id), { type: "json" });
      return e ? json(e) : json({ error: "Không tìm thấy" }, 404);
    }
    if (b.action === "put") {
      const e = b.entry;
      if (!e || !e.id || !e.analysis) return json({ error: "Thiếu id hoặc analysis" }, 400);
      delete e._partial;
      e.savedAt = e.savedAt || Date.now();
      await store.setJSON(String(e.id), e);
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
    if (typeof b.action === "string" && /^(scan_|watch_|runner_|kalo_)/.test(b.action)) {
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
          match: j.match ? String(j.match) : "", brands: Math.min(Number(j.brands) || 0, 5), status: "pending", createdAt: now, createdBy: String(j.by || "").slice(0, 40), watchId: j.watchId || "", kalo: j.kalo ? { type: String(j.kalo.type || "product"), market: String(j.kalo.market || "VN"), keyword: String(j.kalo.keyword || "").slice(0, 80), rows: Math.min(Number(j.kalo.rows) || 20, 60), alt: String(j.kalo.alt || "").slice(0, 80), from: String(j.kalo.from || "").slice(0, 80) } : null };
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
        if (k.id) { const old = await scans.get("kalo/" + String(k.id), { type: "json" }); if (old) { item.createdAt = old.createdAt || item.createdAt; if (item.vids === undefined) item.vids = old.vids; if (item.frames === undefined) item.frames = old.frames; if (!Array.isArray(k.details)) k.details = old.details; if (!k.notes && old.notes) item.notes = old.notes; if (old.pipe) item.pipe = old.pipe; for (const f of ["dropped", "refreshedAt", "refreshLog", "shopMeta"]) if (old[f] !== undefined) item[f] = old[f]; } }
        // phân tích chi tiết từng dòng (mảng cùng độ dài rows, phần tử null = chưa có)
        if (Array.isArray(k.details) && JSON.stringify(k.details).length < 900000) item.details = k.details.slice(0, 60);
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
        await scans.setJSON("kalo/" + cur.id, cur);
        return json({ ok: true });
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
        if (b.notes != null) cur.notes = String(b.notes).slice(0, 9000);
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
        const ov = cur.vids || [], od = cur.details || [], of = cur.frames || [];
        const map = nv.map((v) => (v ? ov.indexOf(v) : -1));
        const details = nv.map((_, j) => (map[j] >= 0 ? od[map[j]] || null : null));
        const frames = nv.map((_, j) => (map[j] >= 0 ? Number(of[map[j]]) || 0 : 0));
        const dropped = Array.isArray(cur.dropped) ? cur.dropped : [];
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
        cur.refreshedAt = now;
        cur.refreshLog = ((cur.refreshLog || []).slice(-9)).concat([{ at: now, added: added.length, dropped: dropIdx.length }]);
        cur.status = "scanned";
        cur.notes = String(cur.notes || "").replace(/\n*CẬP NHẬT \d[^\n]*\n?$/, "") + "\nCẬP NHẬT " + new Date(now + 7 * 3600000).toISOString().slice(0, 10) + ": " + added.length + " video mới vào top, " + dropIdx.length + " video rớt top. Video mới cần phân tích lại; bản chiến lược cần viết lại nếu top đổi nhiều.";
        cur.notes = cur.notes.slice(0, 9000);
        await scans.setJSON("kalo/" + cur.id, cur);
        return json({ ok: true, added, dropped: dropIdx.length });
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
      if (b.action === "playbook_scan_now") { try { return json(await scanSources({ quiet: !!b.quiet, sched: !!b.sched, max: Number(b.max) > 0 ? Math.min(Number(b.max), 10) : undefined })); } catch (e) { return json({ error: e.message }, 500); } }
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
      if (b.action === "playbook_list") {
        const items = (await readAll("item/")).sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)).slice(0, 600);
        const sources = (await readAll("source/")).sort((a, c) => (a.createdAt || 0) - (c.createdAt || 0));
        const runs = (await readAll("run/")).sort((a, c) => (c.at || 0) - (a.at || 0)).slice(0, 30);
        const seen = (await pb.get("seen", { type: "json" })) || [];
        const deep = {};
        for (const v of await readAll("vid/")) if (v && v.id) deep[v.id] = v;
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
        const weekLog = { rereview, lastscan: (await pb.get("tg/lastscan", { type: "json" })) || null, morning: await readAll("week/morning/"), evening: await readAll("week/evening/"), ticks: (await pb.get("week/ticks", { type: "json" })) || {} };
        return json({ items, sources, runs, seen, now, deep, system, suggest, proposeLast, proc, procDraft, procLast, cands, ready, weekLog });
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
        if (t.length > 60000) return json({ error: "Bản đồ quá dài" }, 400);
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
