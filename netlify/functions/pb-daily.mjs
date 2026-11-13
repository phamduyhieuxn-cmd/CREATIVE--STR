import { BASE } from "./lib/pb.mjs";
// Mỗi ngày 08:30 giờ Việt Nam (01:30 UTC). Việc soạn bản tin chạy ở hàm nền (không bị giới hạn 30 giây).
export default async () => {
  await fetch((process.env.URL || BASE()) + "/.netlify/functions/pb-digest-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: "{}" }).catch(() => null);
};
export const config = { schedule: "30 1 * * *" };
