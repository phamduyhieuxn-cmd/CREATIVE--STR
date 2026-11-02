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
    return json({ error: "Hành động không hợp lệ" }, 400);
  } catch (err) {
    return json({ error: "Lỗi máy chủ: " + (err && err.message ? err.message : err) }, 500);
  }
};
