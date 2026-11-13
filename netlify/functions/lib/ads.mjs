import { tg, pbStore, esc } from "./pb.mjs";
// Báo cáo quảng cáo Meta gửi vào nhóm Telegram riêng: chi tiêu, lượt bắt đầu trò chuyện, chi phí mỗi cuộc.
// Cần biến môi trường trên Netlify: META_ACCESS_TOKEN (bắt buộc), META_AD_ACCOUNT_ID (mặc định tài khoản LS 2).
const API = "https://graph.facebook.com/v21.0";
const MSG = "onsite_conversion.messaging_conversation_started_7d";
const acct = () => String(process.env.META_AD_ACCOUNT_ID || "913163407905240").replace(/^act_/, "");
const money = (n) => Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".") + "đ";
const DAYS = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];

export async function adsChatId() {
  if (process.env.ADS_CHAT_ID) return String(process.env.ADS_CHAT_ID);
  try { const c = await pbStore().get("tg/adschat", { type: "json" }); if (c && c.id) return String(c.id); } catch {}
  return "";
}
async function graph(params) {
  const tok = process.env.META_ACCESS_TOKEN;
  if (!tok) throw new Error("Chưa có biến META_ACCESS_TOKEN trên Netlify");
  const u = new URL(API + "/act_" + acct() + "/insights");
  Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
  u.searchParams.set("access_token", tok);
  const r = await fetch(u);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error((j.error && (j.error.message || j.error.type)) || ("Meta trả về lỗi " + r.status));
  return j.data || [];
}
const conv = (row) => Number(((row.actions || []).find((a) => a.action_type === MSG) || {}).value || 0);
const sum = (rows) => rows.reduce((o, r) => ({ spend: o.spend + Number(r.spend || 0), conv: o.conv + conv(r) }), { spend: 0, conv: 0 });
const per = (t) => (t.conv ? money(t.spend / t.conv) : "chưa có cuộc nào");

export async function buildAdsReport(now) {
  const vn = new Date((now || Date.now()) + 7 * 3600 * 1000);
  const hh = String(vn.getUTCHours()).padStart(2, "0"), mm = String(vn.getUTCMinutes()).padStart(2, "0");
  const date = String(vn.getUTCDate()).padStart(2, "0") + "/" + String(vn.getUTCMonth() + 1).padStart(2, "0");
  const f = "spend,actions";
  const [today, byCamp] = await Promise.all([
    graph({ fields: f, date_preset: "today", level: "account" }),
    graph({ fields: "campaign_name," + f, date_preset: "today", level: "campaign", limit: "50" }),
  ]);
  const T = sum(today);
  let t = "📊 <b>Báo cáo Ads · " + hh + ":" + mm + "</b> · " + DAYS[vn.getUTCDay()] + " " + date +
    "\n\n💸 Đã chi hôm nay: <b>" + money(T.spend) + "</b>\n💬 Lượt bắt đầu trò chuyện: <b>" + T.conv + "</b>\n🎯 Chi phí mỗi cuộc trò chuyện: <b>" + per(T) + "</b>";
  const camps = byCamp.filter((r) => Number(r.spend) > 0).sort((a, b) => Number(b.spend) - Number(a.spend));
  if (camps.length) t += "\n\n<b>Theo chiến dịch</b>\n" + camps.map((r) => { const c = conv(r); return "• " + esc(r.campaign_name) + ": " + money(r.spend) + " · " + c + " cuộc" + (c ? " · " + money(Number(r.spend) / c) : ""); }).join("\n");
  if (Number(hh) < 10) {
    try { const Y = sum(await graph({ fields: f, date_preset: "yesterday", level: "account" })); t += "\n\n📅 <b>Hôm qua cả ngày:</b> " + money(Y.spend) + " · " + Y.conv + " cuộc · " + per(Y); } catch {}
  }
  return t;
}
export async function sendAdsReport(opt) {
  const chat = await adsChatId();
  if (!chat) return { ok: false, error: "Chưa có nhóm nhận báo cáo Ads (vào nhóm gõ /ads)" };
  let text;
  try { text = await buildAdsReport(); }
  catch (e) {
    text = "⚠️ <b>Không lấy được số liệu Ads</b>\n" + esc(String(e.message).slice(0, 300)) + "\nKiểm tra mã truy cập Meta trên Netlify (biến META_ACCESS_TOKEN) có còn hạn không.";
    await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML" });
    return { ok: false, error: e.message };
  }
  if (opt && opt.test) text = "🧪 <i>[Chạy thử]</i>\n" + text;
  const r = await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true });
  return { ok: !!(r && r.ok), error: r && r.ok ? "" : (r && r.description) || "" };
}
