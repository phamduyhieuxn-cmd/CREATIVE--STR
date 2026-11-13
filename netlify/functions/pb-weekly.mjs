import { scanSources, BASE } from "./lib/pb.mjs";
// Mỗi thứ Hai 08:00 giờ Việt Nam (01:00 UTC):
// 1) quét các kênh bạn đã thêm, chọn ~5 video cho cả tuần (sáng mỗi ngày gửi bản phân tích 1 video)
// 2) gọi hàm nền tự tìm kênh mới có chủ đề giống, gửi gợi ý về Telegram để bạn bấm Thêm
export default async () => {
  await scanSources({ sched: true });
  await fetch((process.env.URL || BASE()) + "/.netlify/functions/pb-discover-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: "{}" }).catch(() => null);
};
export const config = { schedule: "0 1 * * 1" };
