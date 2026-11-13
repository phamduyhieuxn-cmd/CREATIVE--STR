import { BASE } from "./lib/pb.mjs";
// Mỗi sáng 08:30 giờ Việt Nam (01:30 UTC): bản phân tích của 1 video trong tuần (Chủ nhật: nhắc duyệt kiến thức).
export default async () => {
  await fetch((process.env.URL || BASE()) + "/.netlify/functions/pb-digest-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ part: "morning" }) }).catch(() => null);
};
export const config = { schedule: "30 1 * * *" };
