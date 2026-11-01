import { getStore } from "@netlify/blobs";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Chỉ nhận POST" }, 405);

  const pass = process.env.TEAM_PASSWORD;
  if (!pass) return json({ error: "Chưa cài biến TEAM_PASSWORD trên Netlify" }, 500);
  if (req.headers.get("x-team-pass") !== pass) return json({ error: "Sai mật khẩu" }, 401);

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
      return json({ ok: true });
    }
    return json({ error: "Hành động không hợp lệ" }, 400);
  } catch (err) {
    return json({ error: "Lỗi máy chủ: " + (err && err.message ? err.message : err) }, 500);
  }
};
