import { getStore } from "@netlify/blobs";
import { sendTg } from "./lib/pb.mjs";
// Tự phân tích thư mục thương hiệu Kalodata bằng Claude API: từng video (theo lời thoại đã chép) rồi bản chiến lược 5 phần.
// Gọi bằng POST { id: <mã thư mục thương hiệu> } kèm header x-team-pass. Chạy nền tối đa 15 phút, chạy lại an toàn (bỏ qua video đã phân tích).
const MODEL = () => process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const S = (v, n) => String(v == null ? "" : v).slice(0, n);
const BEATS = ["Hook", "Problem", "Promise", "Mechanism", "Objection", "Proof", "Offer", "Risk reversal", "CTA"];

async function claude(prompt, maxTokens) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("Chưa có ANTHROPIC_API_KEY trên Netlify");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: MODEL(), max_tokens: maxTokens, messages: [{ role: "user", content: prompt }] }),
      });
      const j = await r.json();
      if (r.status === 429 || r.status >= 500) { await new Promise((z) => setTimeout(z, 4000 * (attempt + 1))); continue; }
      if (!r.ok) throw new Error(S((j.error && j.error.message) || "HTTP " + r.status, 200));
      return (j.content || []).map((c) => c.text || "").join("");
    } catch (e) { if (attempt === 2) throw e; await new Promise((z) => setTimeout(z, 3000)); }
  }
  throw new Error("Claude không phản hồi");
}
function parseJson(txt) {
  const a = txt.indexOf("{"), b = txt.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("Claude không trả JSON");
  return JSON.parse(txt.slice(a, b + 1));
}
async function pool(list, n, fn) {
  const out = new Array(list.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); } }));
  return out;
}

const RULES = "Quy tắc khi viết hook/script áp dụng: hook là câu khẳng định, không claim sức khỏe/tâm lý, không tuyệt đối hóa, không bịa số liệu hay lời khách; chỗ cần dữ liệu thật ghi [chèn ...]. Offer thật của LIGHTSOUL: khách mới giảm 10%. Thương hiệu khác ngành vẫn học cơ chế, nhưng đổi sản phẩm, lợi ích và bỏ claim ngành đó. Không dùng '0 đồng' nếu không thật sự 0 đồng. Doanh thu Kalodata là ước tính, kết luận là giả thuyết cần test. Không bịa: lời thoại không có thì present:false.";

const ANGLE_KB = "PHÂN TÍCH ANGLE THEO 4 TẦNG (bắt buộc). Persona: đúng MỘT người, chỉ ghi khi lời thoại hoặc hình nói/cho thấy rõ, không thì \"chưa rõ\". Tầng nhận thức: điểm bắt đầu của người xem. Tầng 1 Angle gốc: vấn đề khách muốn hết hoặc mong muốn chưa đạt, gọi bằng lời của khách (KHÔNG phải tính năng, tóm tắt video, offer hay format). Tầng 2 Sub-angle: MỘT tình huống hẹp bên trong angle, thuộc 1 trong 6 loại: trải nghiệm, hành vi, giải pháp thất bại, khoảnh khắc, cường độ, niềm tin. Tầng 3 Base claim: điều ad hứa, 1 câu. Tầng 4 Cách nói: nhóm EPIC (Emotional = cảm xúc với người thân, tặng quà; Practical = vấn đề cụ thể sản phẩm giải quyết; Identity = bản sắc, thuộc về nhóm; Critical = tiết kiệm tiền, thời gian, công sức) + mẫu angle (Size, Speed, So với đối thủ không nêu tên, Bỏ hạn chế, Câu hỏi, How to, Authority, Before và after, POV, Ba lý do vì sao, Khác). Offer ghi riêng. Ad trộn nhiều angle hoặc chỉ liệt kê tính năng thì ghi đúng như vậy (ví dụ \"không có angle rõ: liệt kê tính năng\"), không bịa một angle. Mỗi tầng có evidence trích câu hoặc cảnh kèm giây; thiếu thì \"chưa rõ\"; điều suy ra ghi confidence \"suy luận\". nhan_xet: ad đứt mạch ở tầng nào. Ghi tags.angle dạng \"<angle gốc> → <sub-angle>\". (Nguồn: Efraim về angle/sub-angle, Nick Theriot về base claim và 10 mẫu, Alessio Cordeddu/99ads về EPIC; chưa kiểm chứng ở Việt Nam.)";

function videoPrompt(ctx, au) {
  const tr = (au.transcript || []).map((x) => (x.t != null ? "[" + x.t + "] " : "") + (x.who ? x.who + ": " : "") + x.text).join("\n");
  return "Bạn là chuyên gia creative quảng cáo TikTok/Meta, phân tích MỘT video bán hàng của đối thủ cho thương hiệu đèn trang trí LIGHTSOUL (Đèn Mây Xoay, Spacelamp). Chỉ dựa vào dữ liệu bên dưới, viết tiếng Việt, ngắn gọn, cụ thể.\n" + RULES + "\n" + ANGLE_KB + "\n" +
    "VIDEO: " + ctx.title + "\nThương hiệu/sản phẩm: " + ctx.scope + "\nSố liệu Kalodata (ước tính 30 ngày): doanh thu " + ctx.rev + ", lượt xem " + ctx.views + ", lượt bán " + ctx.sold + ", dài " + ctx.sec + " giây, đăng " + ctx.date + "\nCaption: " + ctx.caption + "\n\n" +
    "LỜI THOẠI (có mốc thời gian):\n" + S(tr, 9000) + "\nChữ trên hình: " + S(au.onscreen_text, 600) + "\nNhạc/âm thanh: " + S(au.music_sfx, 200) + "\nGiá nhắc tới: " + S(JSON.stringify(au.price_mentions || ""), 300) + "\nOffer nhắc tới: " + S(JSON.stringify(au.offer_mentions || ""), 400) + "\nCTA: " + S(JSON.stringify(au.cta || ""), 300) + "\nHook 3 giây đầu: " + S(au.hook_first3s, 300) + "\nCấu trúc: " + S(JSON.stringify(au.structure || ""), 1200) + "\n\n" +
    "Trả về DUY NHẤT một JSON đúng dạng:\n" +
    "{\"summary\":\"2-3 câu: video làm gì, vì sao bán được\",\"tags\":{\"awareness\":\"Unaware|Problem aware|Solution aware|Product aware|Most aware\",\"format\":\"ngắn\",\"angle\":\"<angle gốc> → <sub-angle>\",\"persona\":\"chỉ khi video nói hoặc cho thấy rõ, không thì chưa rõ\",\"offer\":\"ngắn\"},\"awareness_reason\":\"1 câu\",\"key_factor\":\"yếu tố chính tạo doanh thu, 1 câu\"," +
    "\"hook\":{\"text\":\"câu hook nguyên văn\",\"type\":\"loại hook\",\"concept\":\"ý tưởng hook\",\"first3s\":\"3 giây đầu có gì\"},\"mechanism\":{\"sentence\":\"1 câu cơ chế\",\"driver\":\"động lực chính\",\"needs\":[\"2-3 ý\"],\"keep\":[\"2-3 ý nên giữ\"],\"change\":[\"2-3 ý nên đổi cho LIGHTSOUL\"],\"drop\":[\"1-2 ý bỏ\"]}," +
    "\"angle_model\":{\"persona\":\"đúng một người hoặc chưa rõ\",\"awareness\":\"\",\"angle\":\"tầng 1: vấn đề hoặc mong muốn gốc, lời khách\",\"sub_angle_type\":\"trải nghiệm|hành vi|giải pháp thất bại|khoảnh khắc|cường độ|niềm tin|chưa rõ\",\"sub_angle\":\"tầng 2: tình huống hẹp\",\"base_claim\":\"tầng 3: điều ad hứa, 1 câu\",\"epic\":\"Emotional|Practical|Identity|Critical\",\"template\":\"Size|Speed|So với đối thủ không nêu tên|Bỏ hạn chế|Câu hỏi|How to|Authority|Before và after|POV|Ba lý do vì sao|Khác\",\"evidence\":{\"angle\":\"câu/cảnh kèm giây\",\"sub_angle\":\"\",\"base_claim\":\"\"},\"confidence\":\"chắc|suy luận\",\"nhan_xet\":\"ad đứt mạch ở tầng nào, 1 câu\"},\"layers\":{\"persona\":\"\",\"angle\":\"\",\"hook\":\"\",\"format\":\"\",\"offer\":\"\",\"proof\":\"\"},\"beats\":[" + BEATS.map((b) => "{\"beat\":\"" + b + "\",\"present\":true|false,\"note\":\"ngắn\"}").join(",") + "],\"strengths\":[\"2-4\"],\"weaknesses\":[\"2-4\"],\"lessons\":[\"2-4\"]," +
    "\"adaptations\":[{\"product\":\"Đèn Mây Xoay\",\"fits\":true,\"ingredients\":[\"2\"],\"hook\":\"câu hook áp dụng\",\"script\":[{\"beat\":\"Hook\",\"line\":\"\"},{\"beat\":\"Problem\",\"line\":\"\"},{\"beat\":\"Offer\",\"line\":\"\"}],\"note\":\"\"},{\"product\":\"Đèn Vũ Trụ Spacelamp\",\"fits\":true,\"ingredients\":[\"2\"],\"hook\":\"\",\"script\":[{\"beat\":\"Hook\",\"line\":\"\"},{\"beat\":\"Problem\",\"line\":\"\"},{\"beat\":\"Offer\",\"line\":\"\"}],\"note\":\"\"}]}\n" +
    "Với beats, present chỉ true khi thật sự nghe/thấy trong lời thoại.";
}
function strategyPrompt(scopeTitle, header, vids) {
  const lines = vids.map((v, i) => (i + 1) + ". " + v.rev + " doanh thu, " + v.views + " xem, " + v.sold + " bán | " + v.tags.format + " | angle: " + v.tags.angle + " | awareness: " + v.tags.awareness + " | hook: " + S(v.hook, 140) + " | offer: " + S(v.tags.offer, 100) + " | beat có: " + (v.beats || []).filter((b) => b.present).map((b) => b.beat).join("/") + " | " + S(v.summary, 200)).join("\n");
  return "Bạn là chiến lược gia creative cho LIGHTSOUL (đèn decor, quà tặng: Đèn Mây Xoay, Spacelamp). Viết BẢN CHIẾN LƯỢC về " + scopeTitle + " từ dữ liệu phân tích video bên dưới.\n" + RULES + "\n\n" + header + "\n\nDỮ LIỆU TỪNG VIDEO (xếp theo doanh thu giảm dần):\n" + lines + "\n\n" +
    "ĐÚNG 5 PHẦN, mỗi tiêu đề là một dòng riêng dạng '1. HỌ DÙNG CÁI GÌ, CÁI NÀO RA TIỀN NHẤT', '2. VIDEO TRỤ CỘT VÀ YẾU TỐ LẶP LẠI', '3. OFFER', '4. KHOẢNG TRỐNG HỌ CHƯA KHAI THÁC', '5. 3 HƯỚNG LIGHTSOUL NÊN TEST'. Trong phần dùng dòng thường hoặc dấu • , KHÔNG bắt đầu dòng bằng '2.' hay '3.'.\n" +
    "Dòng đầu bản (trước phần 1) nêu nguồn: đã nghe lời thoại n/" + vids.length + " video. Phần 1: nhóm theo format và theo ANGLE GỐC (tầng 1) rồi tới sub-angle và nhóm EPIC + mẫu (không nhóm theo tên angle tự do; số video, % doanh thu; nêu base claim chung nếu có), tầng nhận thức chủ yếu, doanh thu ÷ lượt bán, beat lặp và beat không ai dùng; chỉ gọi là chiến lược khi một lớp lặp từ 6/10 video trở lên, thấp hơn gọi là xu hướng. Phần 2: % của top 1 và top 3, yếu tố lặp lại. Phần 3: offer suy từ lời thoại, không khẳng định nếu chưa thấy. Phần 4: khoảng trống là giả thuyết. Phần 5: 3 hướng test, mỗi hướng gồm angle mượn từ video nào, tầng nhận thức, format, hook mẫu (có [chèn ...]), sản phẩm, vì sao đáng test, thứ tự đề xuất.\n" +
    "Tổng dưới 4500 ký tự, văn bản thường, không markdown đậm, không bảng.";
}

export default async (req) => {
  if (req.method !== "POST") return new Response("ok");
  if (req.headers.get("x-team-pass") !== process.env.TEAM_PASSWORD) return new Response("forbidden", { status: 403 });
  const body = await req.json().catch(() => ({}));
  const brandId = S(body.id, 80);
  const scans = getStore({ name: "scans", consistency: "strong" });
  const ads = getStore("ads");
  const t0 = Date.now();
  const timeLeft = () => 13.5 * 60000 - (Date.now() - t0);
  const errors = [];
  let brandName = brandId;
  const setPipe = async (state, msg) => {
    try { const cur = await scans.get("kalo/" + brandId, { type: "json" }); if (!cur) return; cur.pipe = { step: "claude", state, msg: S(msg, 300), errors: errors.slice(-15).map((x) => S(x, 300)), at: Date.now() }; await scans.setJSON("kalo/" + brandId, cur); } catch (_) { /* bỏ qua */ }
  };
  try {
    const { blobs } = await scans.list({ prefix: "kalo/" });
    const all = (await Promise.all(blobs.map((x) => scans.get(x.key, { type: "json" })))).filter(Boolean);
    const items = all.filter((x) => x.id === brandId || x.parent === brandId).sort((a, b) => (a.parent ? a.productRank || 9 : 0) - (b.parent ? b.productRank || 9 : 0));
    const brand = items.find((x) => x.id === brandId);
    if (!brand) throw new Error("Không thấy thư mục " + brandId);
    brandName = brand.brand || brand.title;
    await setPipe("running", "Claude đang phân tích " + items.length + " thư mục (" + brandName + ")...");
    let doneVideos = 0, skippedNoAudio = 0, failed = 0, total = 0;
    for (const it of items) {
      const col = (n) => (it.columns || []).findIndex((c) => c === n);
      const det = Array.isArray(it.details) ? it.details.slice() : new Array((it.rows || []).length).fill(null);
      const scope = it.parent ? "sản phẩm " + S(it.productName, 120) + " của " + brandName : "thương hiệu " + brandName;
      const todo = [];
      for (let i = 0; i < (it.rows || []).length; i++) {
        const d = det[i]; total++;
        if (!d) continue;
        const adId = ((JSON.stringify(d).match(/#ad=([A-Za-z0-9_]+)/) || [])[1]) || "";
        if (!adId) continue;
        if (!d.pending && d.depth === "video") { doneVideos++; continue; }
        todo.push({ i, adId, d });
      }
      const results = await pool(todo, 5, async (t) => {
        if (timeLeft() < 90000) return { skip: "hết thời gian" };
        const ad = await ads.get(t.adId, { type: "json" });
        if (!ad || !ad.audio || !(ad.audio.transcript || []).length) { skippedNoAudio++; return { skip: "chưa có lời thoại" }; }
        const row = it.rows[t.i] || [];
        const ctx = { title: S(t.d.title, 160), scope, rev: S(row[col("Doanh thu")], 20), views: S(row[col("Lượt xem")], 20), sold: S(row[col("Lượt bán")], 20), sec: S(row[col("Giây")], 10), date: S(row[col("Ngày đăng")], 20), caption: S(row[col("Caption")], 160) };
        let a = null;
        for (let k = 0; k < 2 && !a; k++) { try { a = parseJson(await claude(videoPrompt(ctx, ad.audio), 6000)); } catch (e) { if (k === 1) { errors.push("Video " + (t.i + 1) + " (" + scope.slice(0, 30) + "): " + S(e.message, 120)); failed++; } } }
        if (!a) return { skip: "lỗi Claude" };
        // ghi mục Kho ad
        const an = ad.analysis || {};
        delete an.pending;
        ad.analysis = Object.assign(an, { summary: S(a.summary, 600), tags: a.tags || {}, awareness_reason: S(a.awareness_reason, 300), key_factor: S(a.key_factor, 300), hook: a.hook || {}, angle_model: a.angle_model || {}, mechanism: a.mechanism || {}, beats: Array.isArray(a.beats) ? a.beats.slice(0, 9) : [], strengths: a.strengths || [], weaknesses: a.weaknesses || [], lessons: a.lessons || [], adaptations: a.adaptations || [], depth: "video", audio: true });
        ad.author = "Claude (Kalodata, tự động)"; ad.mechBy = "claude-auto"; ad.savedAt = Date.now();
        await ads.setJSON(t.adId, ad);
        // ghi detail của thư mục
        const old = t.d;
        const nd = Object.assign({}, old, { depth: "video", audio: true, awareness: S(a.tags && a.tags.awareness, 40), cat: S(a.tags && a.tags.format, 80), key_factor: S(a.key_factor, 300), layers: a.layers || {}, angle_model: a.angle_model || {}, mechanism: a.mechanism || {}, adaptations: a.adaptations || [] });
        delete nd.pending;
        return { det: nd, a, row, i: t.i };
      });
      const ok = [];
      results.forEach((r) => { if (r && r.det) { det[r.i] = r.det; doneVideos++; ok.push(r); } });
      it.details = det;
      await scans.setJSON("kalo/" + it.id, it); // lưu detail trước (chưa đụng notes/pipe của thư mục thương hiệu nếu là brand: ghi lại bên dưới)
      // bản chiến lược cho thư mục này khi có từ 6 video đã phân tích
      const analyzed = (it.details || []).map((d, i) => ({ d, i })).filter((x) => x.d && x.d.depth === "video" && !x.d.pending);
      const needStrategy = analyzed.length >= 6 && (ok.length > 0 || !it.notes || it.notes.length < 1200) && timeLeft() > 120000;
      if (needStrategy) {
        try {
          const vids = [];
          for (const x of analyzed) {
            const adId = ((JSON.stringify(x.d).match(/#ad=([A-Za-z0-9_]+)/) || [])[1]) || "";
            const ad = adId ? await ads.get(adId, { type: "json" }) : null;
            const row = it.rows[x.i] || [];
            vids.push({ rev: S(row[col("Doanh thu")], 20), views: S(row[col("Lượt xem")], 20), sold: S(row[col("Lượt bán")], 20), tags: (ad && ad.analysis && ad.analysis.tags) || {}, hook: (ad && ad.analysis && ad.analysis.hook && ad.analysis.hook.text) || "", beats: (ad && ad.analysis && ad.analysis.beats) || [], summary: (ad && ad.analysis && ad.analysis.summary) || "" });
          }
          const header = it.parent ? "Sản phẩm: " + S(it.productName, 200) + ". Doanh thu 30 ngày " + S(it.productStats && it.productStats.rev, 30) + ", lượt bán " + S(it.productStats && it.productStats.sold, 30) + ", đơn giá trung bình " + S(it.productStats && it.productStats.aov, 30) + "." : "Thương hiệu: " + brandName + ", thị trường " + S(it.market, 10) + ", kỳ " + S(it.period, 40) + ".";
          const notes = (await claude(strategyPrompt(scope, header, vids), 4500)).trim();
          const cur = await scans.get("kalo/" + it.id, { type: "json" });
          cur.notes = S(notes, 9000); cur.status = "done";
          await scans.setJSON("kalo/" + it.id, cur);
          it.notes = cur.notes;
        } catch (e) { errors.push("Bản chiến lược (" + scope.slice(0, 30) + "): " + S(e.message, 120)); }
      }
      await setPipe("running", "Đã phân tích " + doneVideos + "/" + total + " video (" + brandName + ")...");
    }
    const finalMsg = "Claude đã phân tích " + doneVideos + "/" + total + " video" + (skippedNoAudio ? " (" + skippedNoAudio + " video chưa có lời thoại, bỏ qua)" : "") + ", viết bản chiến lược cho thương hiệu và 2 sản phẩm.";
    await setPipe(failed || timeLeft() < 90000 ? "warn" : "ok", finalMsg);
    try { await sendTg("✅ Phân tích xong: " + brandName + "\n" + finalMsg + "\nXem: https://creativestr.netlify.app/quet#kalo=" + brandId); } catch (_) { /* bỏ qua */ }
  } catch (e) {
    errors.push("LỖI: " + S(e.message, 200));
    await setPipe("error", "Phân tích tự động dừng: " + S(e.message, 200));
    try { await sendTg("⚠️ Phân tích tự động lỗi (" + brandName + "): " + S(e.message, 200)); } catch (_) { /* bỏ qua */ }
  }
  return new Response("ok");
};
