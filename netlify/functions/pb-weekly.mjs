import { BASE } from "./lib/pb.mjs";
// Mỗi thứ Hai 08:00 giờ Việt Nam (01:00 UTC):
// 1) quét các kênh bạn đã thêm, chọn ~5 video cho cả tuần (sáng mỗi ngày gửi bản phân tích 1 video).
//    Chạy trong hàm nền pb-scan-background (tối đa 15 phút) để kịp thử lại khi YouTube lỗi.
// 2) gọi hàm nền tự tìm kênh mới có chủ đề giống, gửi gợi ý về Telegram để bạn bấm Thêm
export default async () => {
  const H = { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, U = (process.env.URL || BASE()) + "/.netlify/functions/";
  await fetch(U + "pb-scan-background", { method: "POST", headers: H, body: JSON.stringify({ sched: true }) }).catch(() => null);
  await fetch(U + "pb-discover-background", { method: "POST", headers: H, body: "{}" }).catch(() => null);
};
export const config = { schedule: "0 1 * * 1" };
