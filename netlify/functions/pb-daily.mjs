import { BASE, pbStore } from "./lib/pb.mjs";
// Mỗi sáng 08:30 giờ Việt Nam (01:30 UTC): bản phân tích của 1 video trong tuần (Chủ nhật: nhắc duyệt kiến thức).
// Thêm: nếu lần quét kênh thứ Hai bị hỏng (YouTube lỗi), tự quét lại, tối đa 3 lần trong 6 ngày.
export default async () => {
  const H = { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, U = (process.env.URL || BASE()) + "/.netlify/functions/";
  try {
    const ls = await pbStore().get("tg/lastscan", { type: "json" });
    if (ls && ls.failed && ls.sched && (ls.retry || 0) < 3 && Date.now() - (ls.firstAt || ls.at || 0) < 6 * 864e5) {
      await fetch(U + "pb-scan-background", { method: "POST", headers: H, body: JSON.stringify({ sched: true, retry: (ls.retry || 0) + 1 }) }).catch(() => null);
    }
  } catch (_) { /* không đọc được trạng thái quét thì bỏ qua, vẫn gửi bản tin sáng */ }
  await fetch(U + "pb-digest-background", { method: "POST", headers: H, body: JSON.stringify({ part: "morning" }) }).catch(() => null);
};
export const config = { schedule: "30 1 * * *" };
