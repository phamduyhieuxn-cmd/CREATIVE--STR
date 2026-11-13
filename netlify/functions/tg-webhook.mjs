import { tg, tgSecret, decideItem, pbStore, esc, STAGES, renderCard, approveCardOk, decideCandidate } from "./lib/pb.mjs";
// Telegram gọi vào đây khi bạn bấm nút Duyệt/Bỏ hoặc gửi /start <mã>
export default async (req) => {
  if (req.method !== "POST") return new Response("ok");
  if (req.headers.get("x-telegram-bot-api-secret-token") !== tgSecret()) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  const pb = pbStore();
  const chat = await pb.get("tg/chat", { type: "json" });
  const dchat = await pb.get("tg/dailychat", { type: "json" });
  const mainId = process.env.TELEGRAM_CHAT_ID ? String(process.env.TELEGRAM_CHAT_ID) : (chat && chat.id ? String(chat.id) : "");
  const mine = (id) => String(id) === mainId || !!(dchat && String(dchat.id) === String(id));
  try {
    if (u.message && u.message.text) {
      const m = u.message, cid = m.chat.id, txt = String(m.text).trim();
      if (/^\/daily(@\w+)?$/i.test(txt)) {
        // chỉ chủ bot (người đã kết nối ở chat riêng) được đăng ký nhóm nhận tin hằng ngày
        if (m.chat.type !== "private" && mainId && String(m.from && m.from.id) === mainId) {
          await pb.setJSON("tg/dailychat", { id: cid, title: m.chat.title || "", at: Date.now() });
          await tg("sendMessage", { chat_id: cid, text: "✅ Nhóm này sẽ nhận tin hằng ngày: 8:30 sáng (video phân tích) và 20:00 tối (kiến thức giai đoạn). Các thông báo khác vẫn ở chat riêng." });
        } else await tg("sendMessage", { chat_id: cid, text: "Gõ /daily trong một nhóm có bot, bằng tài khoản đã kết nối Playbook." });
        return new Response("ok");
      }
      if (/^\/ads(@\w+)?$/i.test(txt)) {
        // nhóm nhận báo cáo quảng cáo (chi tiêu, trò chuyện): chỉ chủ bot đăng ký được
        if (m.chat.type !== "private" && mainId && String(m.from && m.from.id) === mainId) {
          await pb.setJSON("tg/adschat", { id: cid, title: m.chat.title || "", at: Date.now() });
          await tg("sendMessage", { chat_id: cid, text: "✅ Nhóm này sẽ nhận báo cáo Ads lúc 8:00, 12:00, 19:00 và 23:50 (chi tiêu, lượt bắt đầu trò chuyện, chi phí mỗi cuộc)." });
        } else await tg("sendMessage", { chat_id: cid, text: "Gõ /ads trong một nhóm có bot, bằng tài khoản đã kết nối Playbook." });
        return new Response("ok");
      }
      if (/^\/dailyoff(@\w+)?$/i.test(txt) && mine(cid) && mainId && String(m.from && m.from.id) === mainId) {
        await pb.delete("tg/dailychat");
        await tg("sendMessage", { chat_id: cid, text: "Đã tắt nhóm tin hằng ngày. Tin sáng/tối quay về chat riêng." });
        return new Response("ok");
      }
      const st = /^\/start\s+([0-9a-f]{8})$/i.exec(txt);
      if (st) {
        const c = await pb.get("tg/code", { type: "json" });
        if (c && c.code === st[1].toLowerCase() && Date.now() < c.exp) {
          await pb.setJSON("tg/chat", { id: cid, name: [m.chat.first_name, m.chat.last_name].filter(Boolean).join(" ") || m.chat.username || "", at: Date.now() });
          await pb.delete("tg/code");
          await tg("sendMessage", { chat_id: cid, text: "✅ Đã kết nối. Từ giờ kiến thức mới và bản tóm tắt hằng ngày sẽ gửi về đây." });
        } else await tg("sendMessage", { chat_id: cid, text: "Mã kết nối sai hoặc đã hết hạn. Vào Playbook → tab Tự động → Kết nối Telegram để lấy mã mới." });
      } else if (!mine(cid)) {
        await tg("sendMessage", { chat_id: cid, text: "Bot này là riêng tư." });
      } else {
        await tg("sendMessage", { chat_id: cid, text: "Bot Playbook LIGHTSOUL. Bạn sẽ nhận kiến thức mới để duyệt và bản tóm tắt lúc 8:30 mỗi ngày." });
      }
    } else if (u.callback_query) {
      const q = u.callback_query, cid = q.message && q.message.chat && q.message.chat.id;
      if (!mine(cid)) { await tg("answerCallbackQuery", { callback_query_id: q.id, text: "Không được phép" }); return new Response("ok"); }
      const redraw = async (stamp) => {
        const rc = await renderCard(stamp);
        if (rc) await tg("editMessageText", { chat_id: cid, message_id: q.message.message_id, parse_mode: "HTML", disable_web_page_preview: true, text: rc.text, reply_markup: { inline_keyboard: rc.kb } });
      };
      const aa = /^aa:(.+)$/.exec(q.data || "");
      const mm = /^(ap|rj):(.+)$/.exec(q.data || "");
      if (aa) {
        const n = await approveCardOk(aa[1]);
        await tg("answerCallbackQuery", { callback_query_id: q.id, text: n ? "Đã duyệt " + n + " mục khớp" : "Không còn mục khớp nào chờ duyệt" });
        await redraw(aa[1]);
      } else if (mm) {
        const it = await decideItem(mm[2], mm[1] === "ap" ? "approved" : "rejected");
        await tg("answerCallbackQuery", { callback_query_id: q.id, text: it ? (mm[1] === "ap" ? "Đã duyệt" : "Đã bỏ") : "Không thấy mục này" });
        if (it && it.card) await redraw(it.card);
        else if (it) await tg("editMessageText", { chat_id: cid, message_id: q.message.message_id, parse_mode: "HTML", text: (mm[1] === "ap" ? "✅ <b>Đã duyệt</b>: " : "🗑 <b>Đã bỏ</b>: ") + esc(it.title) + (it.stage && STAGES[it.stage] ? "\n<i>" + esc(STAGES[it.stage]) + "</i>" : "") });
      } else if (/^(ch|cx):/.test(q.data || "")) {
        const add = q.data.startsWith("ch:");
        const c = await decideCandidate(q.data.slice(3), add);
        await tg("answerCallbackQuery", { callback_query_id: q.id, text: c ? (add ? "Đã thêm vào nguồn: " + c.name : "Đã bỏ gợi ý này") : "Không thấy kênh này" });
        if (c) await tg("sendMessage", { chat_id: cid, parse_mode: "HTML", disable_web_page_preview: true, text: (add ? "➕ Đã thêm kênh <b>" : "🗑 Đã bỏ gợi ý <b>") + esc(c.name) + "</b>" + (add ? ". Tuần sau hệ thống lấy 8 video gần nhất của kênh này (trong 3 tháng) vào lịch học." : "") });
      } else await tg("answerCallbackQuery", { callback_query_id: q.id });
    }
  } catch (e) { /* trả 200 để Telegram không gửi lại liên tục */ }
  return new Response("ok");
};
