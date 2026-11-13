import { BASE } from "./lib/pb.mjs";
// Mỗi tối 20:00 giờ Việt Nam (13:00 UTC): kiến thức của 1 giai đoạn (thứ Hai-thứ Bảy), Chủ nhật ôn lại tuần.
export default async () => {
  await fetch((process.env.URL || BASE()) + "/.netlify/functions/pb-digest-background", { method: "POST", headers: { "Content-Type": "application/json", "x-team-pass": process.env.TEAM_PASSWORD || "" }, body: JSON.stringify({ part: "evening" }) }).catch(() => null);
};
export const config = { schedule: "0 13 * * *" };
