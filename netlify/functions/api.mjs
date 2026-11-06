import { getStore } from "@netlify/blobs";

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
      const light = ads.map((a) => ({ ...a, thumbs: (a.thumbs || []).slice(0, 4), _partial: (a.thumbs || []).length > 4 }));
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
          keywords: (j.keywords || []).slice(0, 8).map(String), brand: j.brand ? String(j.brand) : "", pageId: j.pageId ? String(j.pageId) : "",
          country: String(j.country || "VN").toUpperCase().slice(0, 3), max: Math.min(Number(j.max) || 60, 150), top: Math.min(Number(j.top) || 10, 30),
          match: j.match ? String(j.match) : "", brands: Math.min(Number(j.brands) || 0, 5), status: "pending", createdAt: now, createdBy: String(j.by || "").slice(0, 40), watchId: j.watchId || "", kalo: j.kalo ? { type: String(j.kalo.type || "product"), market: String(j.kalo.market || "VN"), keyword: String(j.kalo.keyword || "").slice(0, 80), rows: Math.min(Number(j.kalo.rows) || 20, 60) } : null };
        await scans.setJSON("job/" + job.id, job);
        return json({ ok: true, job });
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
          columns: (k.columns || []).slice(0, 14).map(String), rows: (k.rows || []).slice(0, 300), notes: String(k.notes || "").slice(0, 3000), createdAt: k.createdAt || now, by: String(k.by || "").slice(0, 40) };
        await scans.setJSON("kalo/" + item.id, item);
        return json({ ok: true, item });
      }
      if (b.action === "kalo_list") return json({ items: (await readAll("kalo/")).sort((a, c) => (c.createdAt || 0) - (a.createdAt || 0)) });
      if (b.action === "kalo_del") { await scans.delete("kalo/" + String(b.id)); return json({ ok: true }); }
    }
    return json({ error: "Hành động không hợp lệ" }, 400);
  } catch (err) {
    return json({ error: "Lỗi máy chủ: " + (err && err.message ? err.message : err) }, 500);
  }
};
