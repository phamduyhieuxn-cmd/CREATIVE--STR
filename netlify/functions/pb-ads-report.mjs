import { sendAdsReport } from "./lib/ads.mjs";
// 8:00, 12:00, 19:00 giờ Việt Nam (01:00, 05:00, 12:00 UTC)
export default async () => { await sendAdsReport(); };
export const config = { schedule: "0 1,5,12 * * *" };
