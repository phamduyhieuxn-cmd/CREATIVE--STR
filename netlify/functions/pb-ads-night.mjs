import { sendAdsReport } from "./lib/ads.mjs";
// 23:50 giờ Việt Nam (16:50 UTC)
export default async () => { await sendAdsReport(); };
export const config = { schedule: "50 16 * * *" };
