// LIGHTSOUL Kalodata Scanner: nhận việc "Top video ra tiền của 1 thương hiệu" từ trang quet,
// quét Kalodata bằng chính Chrome này (đã đăng nhập), lấy khung hình video, đẩy kết quả lên web.
const DEF_API = 'https://creativestr.netlify.app/.netlify/functions/api';
let busy = false;
let pipeCtx = null;
let lastPipeResult = null;
let redirectRefresh = null; // quét tay trúng shop đã có thư mục: mã thư mục cũ để cập nhật thay vì tạo mới // kết quả quy trình (pipeCtx bị xóa khi pipeline xong, nên giữ riêng để nhắn Telegram)
const ERRRE = /^(LỖI|Lỗi)|: lỗi |lỗi khung hình|Chưa nhập|Không thấy|Không tìm|Không mở|Không đọc|không lấy được|không tách được|không kết nối được|chưa có video trên R2|Không đặt được/;

async function cfg() { return chrome.storage.local.get({ api: DEF_API, pass: '', name: 'Chrome chinh', enabled: true, log: [], r2account: '573580acfb35f5ddfab63e8eebc28d97', r2bucket: 'lightsoul', r2pub: 'https://pub-2756dc962ff8409c8d174969d56d0751.r2.dev', r2key: '', r2secret: '' }); }
async function log(msg) {
  const c = await chrome.storage.local.get({ log: [] });
  const t = new Date().toLocaleTimeString('vi-VN');
  c.log.push(t + ' ' + msg); await chrome.storage.local.set({ log: c.log.slice(-60) });
  console.log(msg);
  if (pipeCtx && ERRRE.test(msg) && !pipeCtx.errors.includes(msg)) pipeCtx.errors.push(msg);
}
async function api(action, body) {
  const c = await cfg();
  const r = await fetch(c.api, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-team-pass': c.pass }, body: JSON.stringify(Object.assign({ action }, body || {})) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
// nhắn Telegram (qua máy chủ); lỗi nhắn thì chỉ ghi nhật ký
async function tg(text) { try { await api('playbook_notify', { text }); } catch (e) { await log('Không nhắn được Telegram: ' + e.message); } }
const tgEsc = (s) => String(s || '').replace(/[<>&]/g, ' ').trim();
// Cửa sổ quét riêng: mọi tab Kalodata mở trong cửa sổ này (tab đang hiển thị của cửa sổ đó),
// nên bạn dùng Chrome ở cửa sổ khác, chuyển tab thoải mái mà không làm quét chậm hay kẹt.
let scanWin = null;
async function scanTab(opt) {
  if (scanWin != null) {
    try { await chrome.windows.get(scanWin); return await chrome.tabs.create({ windowId: scanWin, url: opt.url, active: true }); } catch (_) { scanWin = null; }
  }
  const w = await chrome.windows.create({ url: opt.url, focused: true, state: 'maximized' });
  scanWin = w.id;
  return (w.tabs && w.tabs[0]) || (await chrome.tabs.query({ windowId: w.id }))[0];
}
// Link mp4 lấy được khi mở video lúc quét: giữ 3 giờ để bước gắn video dùng luôn, khỏi mở lại Kalodata lần 2
const MP4_TTL = 3 * 3600000;
async function rememberMp4(vid, url) {
  if (!vid || !url) return;
  const c = (await chrome.storage.local.get({ mp4Cache: {} })).mp4Cache || {}, now = Date.now();
  for (const k of Object.keys(c)) if (now - (c[k].at || 0) > MP4_TTL) delete c[k];
  c[String(vid)] = { u: url, at: now };
  await chrome.storage.local.set({ mp4Cache: c });
}
async function cachedMp4(vid) {
  const c = (await chrome.storage.local.get({ mp4Cache: {} })).mp4Cache || {}, x = c[String(vid)];
  return x && Date.now() - (x.at || 0) <= MP4_TTL ? x.u : '';
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '');

// Không hỏi liên tục: trang quet báo thẳng cho tiện ích (content.js). Chỉ còn một lần hỏi dự phòng mỗi 30 phút
// phòng khi bạn gửi yêu cầu rồi đóng trang quá sớm.
chrome.alarms.create('poll', { periodInMinutes: 30 });
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'poll') tick(); });
chrome.runtime.onStartup.addListener(() => tick());
chrome.runtime.onInstalled.addListener(() => { chrome.alarms.create('poll', { periodInMinutes: 30 }); tick(); });
chrome.runtime.onMessage.addListener((m) => { if (m && m.type === 'reload') { setTimeout(() => chrome.runtime.reload(), 300); return; } if (m && m.type === 'tick') tick(); if (m && m.type === 'attach') attachAll(m.id); if (m && m.type === 'products') productsAll(m.id); if (m && m.type === 'meta') metaAll(m.id); if (m && m.type === 'refresh' && m.id) refreshBrand(m.id); if (m && m.type === 'transcribe') transcribeAll(m.prefix); if (m && m.type === 'tr3' && m.id) transcribeAll('', new Set(String(m.id).split(',').filter(Boolean)), false, false); if (m && m.type === 'tr2' && m.id) transcribeAll('', new Set(String(m.id).split(',').filter(Boolean)), false, true); if (m && m.type === 'bench') benchModels(); if (m && m.type === 'vtest') visualTest(); if (m && (m.type === 'vlogin' || m.type === 'vlogin2')) { lastAutoRelogin = 0; onLoginWall({ title: 'Kalodata: [THỬ hết phiên] Top 3 video ra tiền của "wuben lightup" (VN)', country: 'VN', kalo: { type: 'brandvideo', keyword: 'wuben lightup', market: 'VN', rows: 3 } }, m.type === 'vlogin2'); } if (m && m.type === 'pipeline') pipelineAndNotify(m.id); });
// "Chạy lại phần tự động" cũng phải nhắn Telegram khi xong (trước đây chỉ luồng quét mới nhắn)
// Quét lại thành công thì xóa các thẻ lỗi cũ cùng tên (đã được sửa).
async function cleanupOldErrors(job) {
  try {
    const s = await api('scan_list', {});
    const L = (s.jobs || s.items || []).filter((j) => j.kind === 'kalo' && j.status === 'error' && j.id !== job.id && j.title === job.title);
    for (const j of L) await api('scan_del', { id: j.id });
    if (L.length) await log('Đã xóa ' + L.length + ' thẻ lỗi cũ của "' + job.title.slice(0, 60) + '" vì đã quét lại thành công.');
  } catch (_) { /* không quan trọng */ }
}
async function pipelineAndNotify(id) {
  lastPipeResult = null;
  await pipeline(id);
  const res = lastPipeResult && lastPipeResult.id === id ? lastPipeResult : null;
  if (res) { try { await notifyDone('', res.nm, res); } catch (e) { await log('Không nhắn được Telegram: ' + e.message); } }
}

// ---------- gắn video gốc vào các ad đã phân tích trong Kho ad ----------
async function attachAll(onlyId, internal) {
  await log('Nhận lệnh gắn video gốc.');
  if (busy && !internal) { await log('Đang bận với việc khác, bấm lại sau ít phút.'); return; }
  const c = await cfg();
  if (!c.pass) { await log('Chưa nhập mật khẩu team (bấm Lưu).'); return; }
  if (!c.enabled) { await log('Đang tắt "Bật tự quét", hãy bật rồi bấm lại.'); return; }
  if (!c.r2key || !c.r2secret) { await log('Chưa nhập khóa Cloudflare R2 trong cửa sổ tiện ích (Access Key ID và Secret).'); return; }
  const r2 = { account: c.r2account.trim(), bucket: c.r2bucket.trim(), key: c.r2key.trim(), secret: c.r2secret.trim() }, pub = c.r2pub.replace(/\/+$/, '');
  busy = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  const opened = []; let tab = null;
  try {
    const r = await api('kalo_list', {});
    const all = (r.items || r.list || r || []);
    const items = all.filter((x) => x && x.kind === 'brandvideo' && (x.shopId || x.parent) && Array.isArray(x.vids) && (!onlyId || x.id === onlyId));
    await log('Có ' + items.length + ' thư mục thương hiệu để kiểm tra (trên tổng ' + all.length + ' mục).');
    for (const item of items) {
      // mã ad Kho ad của từng video lấy từ link trong phần phân tích chi tiết
      const adIds = item.vids.map((_, i) => { const m = /#ad=([A-Za-z0-9_]+)/.exec(JSON.stringify((item.details || [])[i] || '')); return m ? m[1] : ''; });
      const need = [];
      for (let i = 0; i < item.vids.length; i++) {
        if (!item.vids[i] || !adIds[i]) continue;
        const has = await fetch(pub + '/' + encodeURIComponent(adIds[i]) + '.mp4', { method: 'HEAD' }).then((x) => x.ok).catch(() => false);
        if (!has) need.push(i);
      }
      if (!need.length) { await log('Video đã gắn đủ: ' + item.title); continue; }
      // dùng link mp4 đã lấy lúc quét (vài phút trước), không phải mở lại từng video trên Kalodata
      const viaCache = [];
      for (const i of need) { const u = await cachedMp4(item.vids[i]); if (u) viaCache.push([i, u]); }
      if (viaCache.length) {
        await ensureOffscreen(); await setRefererRule();
        for (const [i, u] of viaCache) {
          const res = await chrome.runtime.sendMessage({ type: 'upload', url: u, adId: adIds[i], r2 }).catch(() => null);
          if (res && res.ok) { need.splice(need.indexOf(i), 1); await log('Video ' + (i + 1) + ': đã đưa lên R2 bằng link lúc quét (' + Math.round(res.size / 1048576 * 10) / 10 + ' MB).'); }
          else await log('Video ' + (i + 1) + ': link lúc quét đã hết hạn, sẽ lấy lại trên Kalodata.');
        }
      }
      if (!need.length) { await log('Video đã gắn đủ (dùng link lúc quét, không mở lại Kalodata): ' + item.title); continue; }
      await log('Gắn video cho ' + need.length + ' ad của "' + (item.brand || item.title) + '"...');
      // tab Kalodata bị đóng giữa chừng ("No tab with id") thì mở lại và làm lại, tối đa 3 lần
      for (let attempt = 0; attempt < 3; attempt++) { try {
      const market = (item.market || 'VN').toUpperCase();
      const end = new Date(Date.now() - 86400000), start = new Date(end.getTime() - 29 * 86400000);
      const range = encodeURIComponent(JSON.stringify([ymd(start), ymd(end)]));
      const common = '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + range;
      const sid = item.parent ? ((all.find((x) => x.id === item.parent) || {}).shopId) : item.shopId;
      const url = 'https://www.kalodata.com/shop/detail?id=' + sid + common + '&cateValue=' + encodeURIComponent('[]');
      // phải mở ở tab đang hiển thị: tab chạy nền không nhận phím Escape nên cửa sổ video không đóng được
      const t = await scanTab({ url, active: true }); tab = t.id; opened.push(tab);
      try { await chrome.windows.update(t.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
      await waitLoaded(tab); await sleep(3000); await dbgAttach(tab);
      if (item.parent) {
        // thư mục sản phẩm: vào tab Sản phẩm của shop, tìm đúng sản phẩm theo tên, mở trang sản phẩm
        const shopTab = tab;
        let okp = false;
        for (let i = 0; i < 6 && !okp; i++) { okp = await exec(shopTab, pgClickTab, ['Sản phẩm']); if (!okp) await sleep(1500); }
        if (!okp) throw new Error('Không thấy tab "Sản phẩm" của shop.');
        if (!(await exec(shopTab, pgWaitProductTable))) throw new Error('Bảng sản phẩm không tải được.');
        await sleep(1500);
        const prods = await exec(shopTab, pgReadProducts);
        const pi = findProduct(prods, item.productName);
        if (pi < 0) throw new Error('Không tìm thấy sản phẩm "' + String(item.productName).slice(0, 40) + '" trong bảng sản phẩm.');
        const info = await exec(shopTab, pgProductRow, [pi]);
        if (!info) throw new Error('Không tìm thấy hàng sản phẩm để bấm.');
        const before = new Set((await chrome.tabs.query({})).map((x) => x.id));
        await sleep(600); await clickAt(shopTab, info.x, info.y);
        let pt = null;
        for (let i = 0; i < 24 && !pt; i++) { await sleep(500); pt = (await chrome.tabs.query({})).find((x) => !before.has(x.id) && /kalodata\.com\/product\/detail/.test(x.url || x.pendingUrl || '')) || null; }
        if (!pt) throw new Error('Không mở được trang sản phẩm.');
        opened.push(pt.id);
        const pm = /[?&]id=(\d+)/.exec(pt.url || pt.pendingUrl || '');
        if (!pm) throw new Error('Không đọc được mã sản phẩm.');
        await chrome.tabs.update(pt.id, { url: 'https://www.kalodata.com/product/detail?id=' + pm[1] + common, active: true });
        try { await chrome.windows.update(pt.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
        await sleep(1500); await waitLoaded(pt.id); await sleep(3000); await dbgAttach(pt.id);
        await dbgDetach(shopTab);
        tab = pt.id;
        let vt = await exec(tab, pgWaitVideoTable);
        for (let i = 0; i < 4 && !vt; i++) { await exec(tab, pgClickVideoTab); vt = await exec(tab, pgWaitVideoTable); }
        if (!vt) throw new Error('Bảng video của sản phẩm không tải được.');
      } else {
        let ok = false;
        for (let i = 0; i < 6 && !ok; i++) { ok = await exec(tab, pgClickVideoTab); if (!ok) await sleep(1500); }
        if (!ok) throw new Error('Không thấy tab "Video & Quảng cáo".');
        if (!(await exec(tab, pgWaitVideoTable))) throw new Error('Bảng video không tải được (đã đăng nhập Kalodata chưa?).');
      }
      let rows = (await exec(tab, pgReadRows)).map(item.parent ? fixRow : (x) => x);
      const revs = rows.map((x) => parseNum(x[3]));
      if (!revs.every((v, i) => i === 0 || revs[i - 1] >= v)) { await exec(tab, pgSortRevenueDesc); await sleep(3000); await exec(tab, pgWaitVideoTable); rows = (await exec(tab, pgReadRows)).map(item.parent ? fixRow : (x) => x); }
      // mở lần lượt các hàng đầu để lấy địa chỉ mp4 theo mã video
      const urlById = {}; const want = new Set(need.map((i) => item.vids[i]));
      for (let i = 0; i < Math.min(rows.length, item.vids.length + 3) && Object.keys(urlById).length < want.size; i++) {
        const v = await exec(tab, pgOpenVideo, [i]);
        if (v && v.id && v.url && !urlById[v.id]) { urlById[v.id] = v.url; await rememberMp4(v.id, v.url); } else if (v && v.id) await log('Hàng ' + (i + 1) + ': cửa sổ video trước chưa đóng, thử đóng lại.');
        for (let k = 0; k < 6; k++) { await pressKey(tab, 'Escape', 'Escape', 27); await sleep(900); if (!(await exec(tab, pgHasVideoModal))) break; }
      }
      for (const ot of opened) { await dbgDetach(ot); await chrome.tabs.remove(ot).catch(() => {}); } opened.length = 0; tab = null;
      await ensureOffscreen(); await setRefererRule();
      for (const i of need) {
        const u = urlById[item.vids[i]];
        if (!u) { noMp4.add(adIds[i]); await log('Video ' + (i + 1) + ': chưa có địa chỉ mp4, tạm bỏ (sẽ gỡ khỏi Kho ad).'); continue; }
        const res = await chrome.runtime.sendMessage({ type: 'upload', url: u, adId: adIds[i], r2 });
        if (res && res.ok) await log('Video ' + (i + 1) + ': đã đưa lên R2 (' + Math.round(res.size / 1048576 * 10) / 10 + ' MB).');
        else await log('Video ' + (i + 1) + ': lỗi gắn video: ' + (res && res.error || 'không rõ'));
      }
      break;
      } catch (e) {
        if (/No tab with id|tab was closed|Cannot access a chrome/i.test(String(e.message)) && attempt < 2) {
          await log('Tab Kalodata bị đóng giữa chừng, mở lại lần ' + (attempt + 2) + '/3 (đừng đóng tab Kalodata đang mở).');
          for (const ot of opened) { await dbgDetach(ot); await chrome.tabs.remove(ot).catch(() => {}); } opened.length = 0; tab = null;
          await sleep(2000); continue;
        }
        throw e;
      } }
    }
    await log('Gắn video xong.');
  } catch (e) { await log('LỖI gắn video: ' + e.message); }
  finally {
    clearInterval(ka); if (!internal) busy = false;
    for (const t of opened) { await dbgDetach(t); await chrome.tabs.remove(t).catch(() => {}); }
  }
}

async function tick() {
  if (busy) return;
  const c = await cfg();
  if (!c.pass || !c.enabled) return;
  busy = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  let pid = '', again = false, kwFrom = '', jobNm = '';
  try {
    const r = await api('kalo_claim', { name: c.name });
    if (r.job && r.job.kalo && r.job.kalo.type === 'discover') { again = true; await discoverBrands(r.job); }
    else if (r.job) { again = true; kwFrom = (r.job.kalo && r.job.kalo.from) || ''; jobNm = (r.job.kalo && r.job.kalo.keyword) || ''; pipeCtx = { id: 'kalo_' + r.job.id, errors: [] }; pid = pipeCtx.id; await runJob(r.job); }
  } catch (e) { await log('Lỗi: ' + e.message); }
  finally { clearInterval(ka); busy = false; }
  // quét xong thì tự chạy tiếp: tạo mục Kho ad, gắn video gốc, chép lời
  if (pid && redirectRefresh) {
    const rid = redirectRefresh; redirectRefresh = null; pipeCtx = null;
    // việc này nằm trong lô từ khóa: bớt 1 thương hiệu phải chờ để tin Telegram của lô không bị treo
    if (kwFrom) await notifyDone(kwFrom, jobNm + ' (đã có thư mục, chỉ cập nhật)', { id: rid, got: 0, total: 0, final: true });
    await refreshBrand(rid);
    pid = '';
  }
  if (pid) {
    await pipeline(pid);
    const res = lastPipeResult && lastPipeResult.id === pid ? lastPipeResult : null;
    try { await notifyDone(kwFrom, (res && res.nm) || jobNm || pid, res); } catch (e) { await log('Không nhắn được Telegram: ' + e.message); }
  }
  // còn việc chờ (ví dụ 3 thương hiệu vừa được tạo) thì làm tiếp; hết việc thì xem có thương hiệu nào đến lịch quét lại 30 ngày
  if (again) await tick(); else { await autoRefreshDue(); await weeklyDue(); await retryTranscripts(); await fbVideosAll(); }
}
// Quét tự động (cài ở trang Quét → Kalodata), giờ Việt Nam (UTC+7), 2 lịch có công tắc riêng:
// - Đối thủ mới: mặc định 20h thứ Hai hằng tuần, tìm thương hiệu CHƯA có thư mục theo từ khóa (mỗi tuần lần lượt 1 từ khóa).
// - Cập nhật kênh đã quét: mặc định 20h ngày cuối tháng (28/29/30/31, tính theo từng tháng); mỗi lần hỏi (30 phút) cập nhật 1 kênh, tối đa maxRefresh kênh.
// Chrome tắt đúng giờ hẹn thì chạy bù lần mở Chrome tiếp theo. Trùng tối (cuối tháng rơi vào thứ Hai) thì làm đối thủ mới trước, xong mới cập nhật.
const VN = 7 * 3600000;
function lastWeekly(nowMs, day, hour) { // mốc hẹn hằng tuần gần nhất đã qua (ms thật)
  const v = new Date(nowMs + VN);
  let s = Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate() - ((v.getUTCDay() - day + 7) % 7), hour);
  if (s > nowMs + VN) s -= 7 * 86400000;
  return s - VN;
}
function lastMonthEnd(nowMs, hour) { // mốc hẹn ngày cuối tháng gần nhất đã qua (ms thật)
  const v = new Date(nowMs + VN);
  let s = Date.UTC(v.getUTCFullYear(), v.getUTCMonth() + 1, 0, hour);
  if (s > nowMs + VN) s = Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), 0, hour);
  return s - VN;
}
async function weeklyDue() {
  if (busy) return;
  const c = await cfg(); if (!c.pass || !c.enabled) return;
  let a; try { a = (await api('kalo_auto_get', {})).auto; } catch (_) { return; }
  if (!a || (!a.onNew && !a.onRefresh)) return;
  const D = 86400000, now = Date.now();
  // 1) đối thủ mới
  if (a.onNew && (a.lastNew || 0) < lastWeekly(now, a.day ?? 1, a.hour ?? 20)) {
    const kws = a.keywords || [], kw = kws.length ? kws[(a.kwIdx || 0) % kws.length] : '';
    await api('kalo_auto_put', { auto: { lastNew: now, kwIdx: ((a.kwIdx || 0) + 1) % Math.max(1, kws.length), lastLog: kw && a.newPerWeek ? 'Tìm đối thủ mới, từ khóa "' + kw + '"' : 'Đến lịch đối thủ mới nhưng chưa có từ khóa' } });
    if (kw && a.newPerWeek > 0) {
      await log('Quét hằng tuần: tìm ' + a.newPerWeek + ' đối thủ mới cho từ khóa "' + kw + '".');
      await tg('🔎 <b>Quét tự động</b>: bắt đầu tìm ' + a.newPerWeek + ' đối thủ mới trên Kalodata, từ khóa "' + tgEsc(kw) + '". Đừng đóng Chrome trong lúc quét.');
      const market = a.market || 'VN';
      await api('scan_create', { job: { kind: 'kalo', title: 'Kalodata: Đối thủ mới hằng tuần, từ khóa "' + kw + '" (' + market + ')', country: market, kalo: { type: 'discover', market, keyword: kw, rows: a.newPerWeek, newOnly: true }, by: 'Tiện ích (quét hằng tuần)' } });
      await tick(); // tick xong sẽ gọi lại weeklyDue để làm tiếp phần cập nhật nếu cũng đến lịch
      return;
    }
  }
  // 2) cập nhật kênh đã quét theo lịch cuối tháng
  if (!a.onRefresh) return;
  let n = a.monthRefreshed || 0, start = a.lastRefresh || 0;
  if (start < lastMonthEnd(now, a.refreshHour ?? 20)) { start = now; n = 0; await api('kalo_auto_put', { auto: { lastRefresh: now, monthRefreshed: 0, lastLog: 'Bắt đầu cập nhật kênh cuối tháng' } }).catch(() => {}); await tg('🔄 <b>Quét tự động</b>: bắt đầu cập nhật các kênh đã quét (đợt cuối tháng), tối đa ' + (a.maxRefresh || 0) + ' kênh, mỗi kênh cách nhau khoảng 30 phút. Mỗi kênh xong sẽ nhắn kết quả.'); }
  if (now - start > 10 * D || n >= (a.maxRefresh || 0)) return;
  let all; try { all = (await api('kalo_list', {})).items || []; } catch (_) { return; }
  const last = (x) => x.refreshedAt || x.createdAt || 0;
  const due = all.filter((x) => x.kind === 'brandvideo' && !x.parent && x.shopId && now - last(x) >= (a.refreshDays || 20) * D && now - (x.refreshTriedAt || 0) >= D).sort((x, y) => last(x) - last(y))[0];
  if (!due) return;
  n++;
  await log('Cập nhật cuối tháng: kênh ' + n + '/' + a.maxRefresh + ': ' + (due.brand || due.title));
  try { await api('kalo_patch', { id: due.id, refreshTriedAt: now }); await api('kalo_auto_put', { auto: { monthRefreshed: n, lastLog: 'Đã cập nhật ' + n + '/' + a.maxRefresh + ' kênh đợt cuối tháng (mới nhất: ' + (due.brand || '') + ')' } }); } catch (_) { return; }
  await refreshBrand(due.id);
}
// Quét lại theo lịch: thương hiệu bật "Tự quét lại mỗi 30 ngày" mà lần quét gần nhất đã quá 30 ngày.
// Mỗi lần chỉ quét 1 thương hiệu; lỗi thì 1 ngày sau mới thử lại.
async function autoRefreshDue() {
  if (busy) return;
  const c = await cfg(); if (!c.pass || !c.enabled) return;
  let all; try { all = (await api('kalo_list', {})).items || []; } catch (_) { return; }
  const now = Date.now(), D = 86400000, last = (x) => x.refreshedAt || x.createdAt || 0;
  const due = all.filter((x) => x.kind === 'brandvideo' && !x.parent && x.shopId && x.autoRefresh && now - last(x) >= 30 * D && now - (x.refreshTriedAt || 0) >= D).sort((a, b) => last(a) - last(b))[0];
  if (!due) return;
  await log('Đến lịch quét lại 30 ngày: ' + (due.brand || due.title));
  try { await api('kalo_patch', { id: due.id, refreshTriedAt: now }); } catch (_) { /* bỏ qua */ }
  await refreshBrand(due.id);
}

// ---------- tiện ích gọi trang ----------
async function exec(tabId, func, args) {
  const r = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args: args || [] });
  return r && r[0] ? r[0].result : undefined;
}
async function waitLoaded(tabId, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const t = await chrome.tabs.get(tabId);
    if (t.status === 'complete') return;
    await sleep(400);
  }
}
async function dbgAttach(tabId) { try { await chrome.debugger.attach({ tabId }, '1.3'); } catch (e) { if (!/already/i.test(String(e.message))) throw e; } }
async function dbgDetach(tabId) { try { await chrome.debugger.detach({ tabId }); } catch (e) { /* đã tách */ } }
const cmd = (tabId, method, params) => chrome.debugger.sendCommand({ tabId }, method, params || {});
async function pressKey(tabId, key, code, vk, text) {
  await cmd(tabId, 'Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, text });
  await cmd(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}
async function clickAt(tabId, x, y) {
  await cmd(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await cmd(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cmd(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}

// ---------- hàm chạy trong trang Kalodata ----------
function pgWaitSearch() {
  return new Promise((res) => {
    const t0 = Date.now();
    (function f() {
      const i = [...document.querySelectorAll('input')].find((x) => /tìm kiếm tên cửa hàng|Thêm cửa hàng/i.test(x.placeholder || '') || /tìm kiếm/i.test(x.placeholder || ''));
      if (i) { i.focus(); i.select(); const m = [...document.querySelectorAll('*')].some((e) => e.children.length === 0 && /\*{3,}/.test(e.textContent || '')); return res({ ok: true, masked: m }); }
      if (Date.now() - t0 > 20000) return res({ ok: false, placeholders: [...document.querySelectorAll('input')].map((x) => x.placeholder).slice(0, 6) });
      setTimeout(f, 400);
    })();
  });
}
function pgFindShopRow(target) {
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '');
  const T = norm(target);
  const cands = [];
  document.querySelectorAll('tbody tr').forEach((tr) => {
    const leaves = [...tr.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim());
    for (const e of leaves) {
      const n = norm(e.textContent);
      if (!n) continue;
      // khớp khi tên trên bảng chứa tên cần tìm, hoặc ngược lại nhưng phải dài ít nhất 60% (tránh chọn nhầm shop tên ngắn như "Light." khi tìm "wuben lightup")
      if (n === T || n.includes(T) || (T.includes(n) && n.length >= Math.max(4, Math.ceil(T.length * 0.6)))) {
        const b = e.getBoundingClientRect();
        if (b.width > 0 && b.height > 0) { cands.push({ name: e.textContent.trim(), exact: n === T, x: b.left + b.width / 2, y: b.top + b.height / 2, masked: /\*{3,}/.test(tr.innerText) }); break; }
      }
    }
  });
  cands.sort((a, b) => (b.exact ? 1 : 0) - (a.exact ? 1 : 0));
  return { cands: cands.slice(0, 5), all: [...document.querySelectorAll('tbody tr')].length };
}
function pgClickVideoTab() {
  const els = [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim() === 'Video & Quảng cáo' && e.getBoundingClientRect().top > 60);
  if (!els.length) return false;
  els[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
  return true;
}
function pgWaitVideoTable() {
  return new Promise((res) => {
    const t0 = Date.now();
    (function f() {
      try { for (const m of document.querySelectorAll('.ant-modal-root')) { if (!m.querySelector('.ant-modal')) continue; const c = m.querySelector('.ant-modal-close, svg.cursor-pointer, [class*="close" i]'); if (c) c.dispatchEvent(new MouseEvent('click', { bubbles: true })); else m.style.display = 'none'; } } catch (e) {}
      const tb = [...document.querySelectorAll('table')].find((t) => /Nội dung Video/.test(t.innerText));
      const rows = tb ? [...tb.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 6) : [];
      if (rows.length) { window.__vrows = rows; return res(rows.length); }
      if (Date.now() - t0 > 25000) return res(0);
      setTimeout(f, 500);
    })();
  });
}
function pgReadRows() {
  const tb = [...document.querySelectorAll('table')].find((t) => /Nội dung Video/.test(t.innerText));
  const rows = [...tb.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 6);
  window.__vrows = rows;
  return rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.innerText.replace(/\s+/g, ' ').trim().slice(0, 400)));
}
function pgSortRevenueDesc() {
  const tb = [...document.querySelectorAll('table')].find((t) => /Nội dung Video/.test(t.innerText));
  const th = [...tb.querySelectorAll('th')].find((x) => /Doanh thu/.test(x.innerText));
  if (th) { th.dispatchEvent(new MouseEvent('click', { bubbles: true })); return true; }
  return false;
}
function pgOpenVideo(i) {
  return new Promise(async (res) => {
    const tb = [...document.querySelectorAll('table')].find((t) => /Nội dung Video/.test(t.innerText));
    const rows = [...tb.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 6);
    const r = rows[i]; if (!r) return res({ id: '', why: 'không có hàng' });
    r.scrollIntoView({ block: 'center' });
    await new Promise((z) => setTimeout(z, 500));
    const td = r.querySelectorAll('td')[1]; const b = td.getBoundingClientRect();
    const e = document.elementFromPoint(b.left + 32, b.top + b.height / 2);
    if (e) e.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const t0 = Date.now();
    (function f() {
      const v = document.querySelector('video');
      const src = v && (v.src || (v.querySelector('source') && v.querySelector('source').src)) || '';
      const m = /video\/(\d{10,})/.exec(src);
      if (m) return res({ id: m[1], url: src });
      if (/Video đã bị xóa hoặc ẩn/.test(document.body.innerText)) return res({ id: '', why: 'video đã bị xóa hoặc ẩn' });
      if (Date.now() - t0 > 9000) return res({ id: '', why: 'không thấy video' });
      setTimeout(f, 400);
    })();
  });
}
function pgHasVideoModal() { return !!document.querySelector('video') || /Video đã bị xóa hoặc ẩn/.test(document.body.innerText); }

// ---------- khám phá: từ khóa -> 3 thương hiệu doanh số lớn nhất -> tạo thư mục và quét từng thương hiệu ----------
// Kalodata hết phiên: hiện bảng đăng nhập hoặc nút Đăng nhập và số liệu bị ẩn
function pgLoginWall() {
  const t = document.body.innerText || '';
  if (/Đăng nhập bằng mã xác nhận|Quên mật khẩu|Cách mật khẩu/.test(t) && document.querySelector('.ant-modal, [role="dialog"], .modal')) return true;
  const btn = [...document.querySelectorAll('button, a, div')].find((e) => e.children.length === 0 && /^Đăng nhập$/.test((e.textContent || '').trim()) && e.getBoundingClientRect().top < 90);
  return !!btn;
}
// Nhận biết chưa đăng nhập rộng hơn pgLoginWall: trang đăng nhập, số liệu bị ẩn (***), hoặc nút Đăng nhập trên thanh đầu.
function pgLoggedOut() {
  if (/\/login/.test(location.pathname)) return true;
  const t = document.body.innerText || '';
  if (/\*{3,}/.test(t)) return true;
  if (/Đăng nhập bằng mã xác nhận|Quên mật khẩu/.test(t)) return true;
  const btn = [...document.querySelectorAll('button, a, div, span')].find((e) => e.children.length === 0 && /^(Đăng nhập|Đăng ký miễn phí|Log in|Sign in)$/i.test((e.textContent || '').trim()) && e.getBoundingClientRect().top < 90);
  return !!btn;
}
// Kalodata hay hiện popup quảng cáo (ant-modal) che trang, chặn gõ phím: tự đóng
function pgDismissPopups() {
  let n = 0;
  for (const m of document.querySelectorAll('.ant-modal-root')) {
    if (!m.querySelector('.ant-modal')) continue;
    const c = m.querySelector('.ant-modal-close, svg.cursor-pointer, [class*="close" i]');
    if (c) { c.dispatchEvent(new MouseEvent('click', { bubbles: true })); n++; }
    else { m.style.display = 'none'; n++; }
  }
  for (const b of document.querySelectorAll('button, div, span')) {
    if (b.children.length === 0 && /^(Đã hiểu|Bỏ qua|Để sau|Đóng)$/.test((b.textContent || '').trim()) && b.closest('.ant-modal, .ant-popover, .ant-notification')) { b.dispatchEvent(new MouseEvent('click', { bubbles: true })); n++; }
  }
  return n;
}
// thông tin để biết vì sao bảng không hiện (gửi cho Claude)
function pgDiag() {
  const i = [...document.querySelectorAll('input')].find((x) => /sản phẩm/i.test(x.placeholder || ''));
  return { url: location.href.slice(0, 160), vis: document.visibilityState, input: i ? i.value : null, modals: document.querySelectorAll('.ant-modal-root .ant-modal').length,
    tables: [...document.querySelectorAll('table')].map((t) => [t.querySelectorAll('tbody tr').length, /₫/.test(t.innerText)]), body: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 220) };
}
// đặt chữ vào ô tìm như người gõ (React cần sự kiện input), trả về giá trị ô sau khi đặt
function pgSetSearch(kw) {
  const i = [...document.querySelectorAll('input')].find((x) => /sản phẩm/i.test(x.placeholder || '')) || [...document.querySelectorAll('input')].find((x) => /tìm kiếm/i.test(x.placeholder || ''));
  if (!i) return null;
  i.focus();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  set.call(i, kw);
  i.dispatchEvent(new Event('input', { bubbles: true }));
  i.dispatchEvent(new Event('change', { bubbles: true }));
  return i.value;
}
function pgWaitProdSearch() {
  return new Promise((res) => {
    const t0 = Date.now();
    (function f() {
      try { for (const m of document.querySelectorAll('.ant-modal-root')) { if (!m.querySelector('.ant-modal')) continue; const c = m.querySelector('.ant-modal-close, svg.cursor-pointer, [class*="close" i]'); if (c) c.dispatchEvent(new MouseEvent('click', { bubbles: true })); else m.style.display = 'none'; } } catch (e) {}
      const i = [...document.querySelectorAll('input')].find((x) => /sản phẩm/i.test(x.placeholder || '')) || [...document.querySelectorAll('input')].find((x) => /tìm kiếm/i.test(x.placeholder || ''));
      if (i) { i.focus(); i.select(); return res({ ok: true }); }
      if (Date.now() - t0 > 20000) return res({ ok: false });
      setTimeout(f, 400);
    })();
  });
}
// trang xếp hạng: bảng tiêu đề và bảng dữ liệu là hai bảng riêng
function pgRankBody() {
  const ts = [...document.querySelectorAll('table')];
  for (const t of ts) {
    const rows = [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText));
    if (rows.length) return rows;
  }
  return [];
}
function pgWaitRank() {
  const pgRankBody = () => { for (const t of document.querySelectorAll('table')) { const rows = [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText)); if (rows.length) return rows; } return []; };
  return new Promise((res) => {
    const t0 = Date.now();
    (function f() {
      try { for (const m of document.querySelectorAll('.ant-modal-root')) { if (!m.querySelector('.ant-modal')) continue; const c = m.querySelector('.ant-modal-close, svg.cursor-pointer, [class*="close" i]'); if (c) c.dispatchEvent(new MouseEvent('click', { bubbles: true })); else m.style.display = 'none'; } } catch (e) {}
      const n = pgRankBody().length;
      if (n) return res(n);
      if (Date.now() - t0 > 25000) return res(0);
      setTimeout(f, 500);
    })();
  });
}
function pgReadRank() {
  const pgRankBody = () => { for (const t of document.querySelectorAll('table')) { const rows = [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText)); if (rows.length) return rows; } return []; };
  const rows = pgRankBody(); if (!rows.length) return null;
  let ri = -1;
  for (const t of document.querySelectorAll('table')) { const ths = [...t.querySelectorAll('th')].map((x) => x.innerText.replace(/\s+/g, ' ').trim()); const i = ths.findIndex((x) => /^Doanh thu/.test(x)); if (i >= 0) { ri = i; break; } }
  return { masked: /\*{3,}/.test(rows[0].innerText), ri, rows: rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.innerText.replace(/\s+/g, ' ').trim().slice(0, 200))) };
}
function pgRankRow(i) {
  const pgRankBody = () => { for (const t of document.querySelectorAll('table')) { const rows = [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText)); if (rows.length) return rows; } return []; };
  const rows = pgRankBody(); const r = rows[i]; if (!r) return null;
  r.scrollIntoView({ block: 'center' });
  const leaves = [...r.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim().length > 8 && !/^[₫\d.,\s%/]+(tỉ|tr|k)?$/.test(e.textContent.trim()));
  leaves.sort((a, b) => b.textContent.length - a.textContent.length);
  const e = leaves[0]; if (!e) return null;
  const b = e.getBoundingClientRect();
  return { name: e.textContent.trim(), x: b.left + Math.min(b.width / 2, 120), y: b.top + b.height / 2 };
}
function pgShopName() {
  return new Promise((res) => {
    const t0 = Date.now();
    (function f() {
      const t = document.body.innerText, i = t.indexOf('Phí vận chuyển');
      if (i > 0) {
        const clean = (x) => x.replace(/[​-‏‪-‮⁠﻿]/g, '').trim();
        const ln = t.slice(Math.max(0, i - 400), i).split('\n').map(clean).filter((x) => /[A-Za-zÀ-ỹ0-9]/.test(x));
        const isRate = (x) => /^[\d.,]+\s*\/\s*5$/.test(x) || /^(Xếp hạng|Giá bán|Tỉ lệ hoa hồng)\s*:?$/i.test(x);
        const last = ln[ln.length - 1] || '', prev = ln[ln.length - 2] || '';
        if (last && !isRate(last)) return res(isRate(prev) || !prev ? { name: last, alt: '', raw: ln.slice(-3) } : { name: prev, alt: last, raw: ln.slice(-3) });
      }
      if (Date.now() - t0 > 12000) return res(null);
      setTimeout(f, 500);
    })();
  });
}
function pgShopRev(target) {
  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '');
  const T = norm(target); if (!T) return null;
  let ri = 2, vi = -1, hdr = [];
  for (const t of document.querySelectorAll('table')) { const ths = [...t.querySelectorAll('th')].map((x) => x.innerText.replace(/\s+/g, ' ').trim()); const i = ths.findIndex((x) => norm(x) === 'doanhthu'); if (i >= 0) { ri = i; hdr = ths; vi = ths.findIndex((x) => norm(x) === 'doanhthutuvideo'); if (vi < 0) vi = ths.findIndex((x) => norm(x).includes('tuvideo')); break; } }
  let best = null;
  for (const tr of document.querySelectorAll('tbody tr')) {
    const tds = [...tr.querySelectorAll('td')]; if (tds.length < 5) continue;
    const leaves = [...tds[1].querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim());
    for (const e of leaves) {
      const n = norm(e.textContent); if (!n) continue;
      const exact = n === T;
      if (exact || n.includes(T) || T.includes(n)) {
        if (!best || (exact && !best.exact)) best = { name: e.textContent.trim(), exact, masked: /\*{3,}/.test(tr.innerText), rev: (tds[ri] ? tds[ri].innerText : '').replace(/\s+/g, ' ').trim(), vrev: (vi >= 0 && tds[vi] ? tds[vi].innerText : '').replace(/\s+/g, ' ').trim(), cols: vi < 0 ? hdr.join(' | ').slice(0, 300) : '' };
        break;
      }
    }
  }
  return best;
}
async function discoverBrands(job) {
  const k = job.kalo || {}, market = (k.market || 'VN').toUpperCase(), kw = k.keyword || '', NB = Math.max(1, Math.min(Number(k.rows) || 3, 5)), NP = 10;
  await log('Khám phá thương hiệu cho từ khóa "' + kw + '"...');
  const opened = [];
  const prog = (step, msg, n, of) => api('scan_progress', { id: job.id, step, total: 4, n: n || 0, of: of || 0, msg }).catch(() => {});
  try {
    if (!kw) throw new Error('Chưa có từ khóa.');
    await prog(1, 'Mở Kalodata và tìm từ khóa "' + kw + '"');
    const before = new Set((await chrome.tabs.query({})).map((t) => t.id));
    // mở ở tab đang hiển thị: tab chạy nền bị Chrome làm chậm nên bảng Kalodata không vẽ ra
    const t = await scanTab({ url: 'https://www.kalodata.com/product?language=vi-VN&currency=VND&region=' + market, active: true });
    try { await chrome.windows.update(t.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
    opened.push(t.id); await waitLoaded(t.id); await sleep(2500); await dbgAttach(t.id);
    const s1 = await exec(t.id, pgWaitProdSearch);
    if (!s1 || !s1.ok) throw new Error('Không thấy ô tìm sản phẩm trên Kalodata (đã đăng nhập chưa?).');
    if (await exec(t.id, pgLoginWall)) throw new Error('Kalodata đã hết phiên đăng nhập trên Chrome này. Mở kalodata.com, đăng nhập lại (giữ tab đó), rồi bấm Chạy lại.');
    for (let i = 0; i < 3; i++) { await exec(t.id, pgDismissPopups).catch(() => 0); await sleep(700); }
    // gõ từ khóa, kiểm tra ô tìm đã nhận đúng chữ rồi mới Enter; thử tối đa 3 lần
    let nrank = 0, dg = null;
    for (let attempt = 0; attempt < 3 && !nrank; attempt++) {
      await exec(t.id, pgWaitProdSearch);
      await exec(t.id, pgSetSearch, [kw]).catch(() => 0);
      await sleep(400);
      await pressKey(t.id, 'Enter', 'Enter', 13, '\r');
      await sleep(4000);
      await exec(t.id, pgDismissPopups).catch(() => 0);
      if (await exec(t.id, pgLoginWall)) throw new Error('Kalodata đã hết phiên đăng nhập trên Chrome này (hiện bảng đăng nhập khi tìm kiếm). Mở kalodata.com, đăng nhập lại, rồi bấm Chạy lại.');
      for (let w = 0; w < 4 && !nrank; w++) { nrank = await exec(t.id, pgWaitRank).catch(() => 0); if (!nrank) await sleep(2000); }
      if (!nrank) dg = await exec(t.id, pgDiag).catch((e) => 'diag lỗi: ' + e.message);
    }
    if (!nrank) {
      await log('Chẩn đoán: ' + JSON.stringify(dg));
      throw new Error('Không có sản phẩm nào cho từ khóa "' + kw + '" (hoặc bảng không tải được). Chẩn đoán: ' + JSON.stringify(dg).slice(0, 600));
    }
    const rk = await exec(t.id, pgReadRank);
    if (!rk || !rk.rows.length) throw new Error('Không đọc được bảng sản phẩm.');
    if (rk.masked) throw new Error('Kalodata đang ẩn số liệu (chưa đăng nhập hoặc hết phiên). Đăng nhập Kalodata trên Chrome này rồi gửi lại.');
    assertVND(rk.rows.map((r) => r[rk.ri >= 0 ? rk.ri : 2]));
    const n = Math.min(NP, rk.rows.length);
    await prog(2, 'Mở từng sản phẩm để xem cửa hàng bán', 0, n);
    const shops = new Map(); const seen = new Set(); const warn = [];
    for (let i = 0; i < n; i++) {
      await prog(2, 'Mở sản phẩm ' + (i + 1) + '/' + n + ' để xem cửa hàng', i, n);
      const row = rk.rows[i];
      let rev = rk.ri >= 0 ? parseNum(row[rk.ri]) : 0; if (!rev) rev = parseNum(row[2]);
      const pr = await exec(t.id, pgRankRow, [i]);
      if (!pr) { warn.push('SP ' + (i + 1) + ': không tìm thấy dòng'); continue; }
      await clickAt(t.id, pr.x, pr.y);
      let dt = null;
      for (let j = 0; j < 24 && !dt; j++) {
        await sleep(500);
        const ts = await chrome.tabs.query({});
        dt = ts.find((x) => /kalodata\.com\/product\/detail/.test(x.url || x.pendingUrl || '') && !before.has(x.id) && !seen.has(x.id)) || null;
      }
      if (!dt) { warn.push('SP ' + (i + 1) + ': không mở được trang chi tiết'); await log('SP ' + (i + 1) + ': không mở được trang chi tiết'); continue; }
      seen.add(dt.id); opened.push(dt.id);
      await waitLoaded(dt.id); await sleep(1200);
      const sh = await exec(dt.id, pgShopName);
      await chrome.tabs.remove(dt.id).catch(() => {});
      if (!sh) { warn.push('SP ' + (i + 1) + ': không đọc được tên cửa hàng'); await log('SP ' + (i + 1) + ': không đọc được tên cửa hàng'); continue; }
      const key = norm(sh.name);
      if (!key) { warn.push('SP ' + (i + 1) + ': tên cửa hàng đọc ra rỗng ' + JSON.stringify(sh.raw || sh).slice(0, 120)); await log('SP ' + (i + 1) + ': tên cửa hàng rỗng ' + JSON.stringify(sh).slice(0, 160)); continue; }
      const cur = shops.get(key) || { name: sh.name, alt: sh.alt, rev: 0, n: 0, top: pr.name.slice(0, 60), topRev: 0 };
      cur.rev += rev; cur.n++; if (rev > cur.topRev) { cur.topRev = rev; cur.top = pr.name.slice(0, 60); }
      shops.set(key, cur);
      await log('SP ' + (i + 1) + ': ' + sh.name + ' · ' + vnd(rev));
    }
    for (const x of opened) { await dbgDetach(x); await chrome.tabs.remove(x).catch(() => {}); }
    opened.length = 0;
    // xếp hạng theo doanh thu 30 ngày của chính cửa hàng (bảng Xếp hạng cửa hàng)
    const list = [...shops.values()].slice(0, 8);
    // tab hiển thị (tab nền bị Chrome làm chậm nên bảng cửa hàng không vẽ ra)
    const st = await scanTab({ url: 'https://www.kalodata.com/shop?language=vi-VN&currency=VND&region=' + market, active: true });
    try { await chrome.windows.update(st.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
    opened.push(st.id); await waitLoaded(st.id); await sleep(2500); await dbgAttach(st.id);
    await exec(st.id, pgDismissPopups).catch(() => 0);
    let li = 0;
    for (const x of list) {
      await prog(3, 'Tra doanh thu cửa hàng "' + x.name + '" (' + (li + 1) + '/' + list.length + ')', li++, list.length);
      let r = null;
      for (const nm of [x.name, x.alt].filter(Boolean)) {
        const s2 = await exec(st.id, pgWaitSearch);
        if (!s2 || !s2.ok) { warn.push('Không thấy ô tìm cửa hàng'); break; }
        const setv = await exec(st.id, pgSetSearch, [nm]).catch(() => null);
        if (setv !== nm) await cmd(st.id, 'Input.insertText', { text: nm });
        await sleep(400);
        await pressKey(st.id, 'Enter', 'Enter', 13, '\r');
        await sleep(3500);
        await exec(st.id, pgDismissPopups).catch(() => 0);
        for (let w = 0; w < 4 && !r; w++) { r = await exec(st.id, pgShopRev, [nm]).catch(() => null); if (!r) await sleep(2000); }
        if (r) break;
      }
      x.shopRev = 0;
      if (!r) { warn.push('Không tìm thấy doanh thu của "' + x.name + '"'); await log('Không tìm thấy doanh thu của ' + x.name); continue; }
      if (r.masked) throw new Error('Kalodata đang ẩn số liệu (chưa đăng nhập hoặc hết phiên). Đăng nhập Kalodata trên Chrome này rồi gửi lại.');
      assertVND([r.rev, r.vrev]);
      x.shopRev = parseNum(r.rev); x.vidRev = parseNum(r.vrev);
      if (!r.exact) warn.push('"' + x.name + '" khớp gần đúng với "' + r.name + '"');
      await log('Cửa hàng ' + x.name + ': ' + r.rev + ', từ video ' + (r.vrev || ('không đọc được' + (r.cols ? '; các cột Kalodata đang hiện: ' + r.cols : ''))) + ' (30 ngày)');
    }
    for (const x of opened) { await dbgDetach(x); await chrome.tabs.remove(x).catch(() => {}); }
    opened.length = 0;
    // điểm = 50% doanh thu sản phẩm thuộc từ khóa (đúng ngành) + 50% doanh thu từ video của shop (ra tiền nhờ video), mỗi phần so với shop cao nhất
    const mx = (f) => Math.max(1, ...list.map(f));
    const mR = mx((x) => x.rev || 0), mV = mx((x) => x.vidRev || 0);
    list.forEach((x) => { x.score = Math.round(50 * (x.rev || 0) / mR + 50 * (x.vidRev || 0) / mV); });
    const rank = list.sort((a, b) => b.score - a.score || b.shopRev - a.shopRev);
    if (!rank.some((x) => x.shopRev > 0)) throw new Error('Không lấy được doanh thu của cửa hàng nào. ' + warn.join('; '));
    await prog(4, 'Tạo thư mục và việc quét cho ' + NB + ' thương hiệu', 0, 0);
    // thư mục thương hiệu đã có thì không quét lại
    const have = ((await api('kalo_list', {})).items || []).filter((x) => x.kind === 'brandvideo' && !x.parent).map((x) => norm(x.brand || ''));
    const isHave = (x) => have.includes(norm(x.name)) || (x.alt && have.includes(norm(x.alt)));
    // quét hằng tuần (newOnly): bỏ qua thương hiệu đã có thư mục, lấy NB thương hiệu mạnh nhất CHƯA quét
    const pickSet = new Set(k.newOnly ? rank.filter((x) => x.shopRev > 0 && !isHave(x)).slice(0, NB) : rank.slice(0, NB));
    const picks = [...pickSet], rows = [];
    let created = 0;
    for (let i = 0; i < rank.length; i++) {
      const x = rank[i]; let stt = '';
      if (k.newOnly && isHave(x)) stt = 'Đã có thư mục (cập nhật theo lịch)';
      else if (pickSet.has(x)) {
        if (isHave(x)) stt = 'Đã có thư mục, không quét lại';
        else {
          await api('scan_create', { job: { kind: 'kalo', title: 'Kalodata: Top 10 video ra tiền của "' + x.name + '" (' + market + ')', country: market, kalo: { type: 'brandvideo', market, keyword: x.name, alt: x.alt, rows: 10, from: kw }, by: 'Tiện ích (từ khóa ' + kw + ')' } });
          stt = 'Đã tạo thư mục, đang quét'; created++;
        }
      } else stt = k.newOnly ? 'Không chọn tuần này' : 'Ngoài top ' + NB;
      rows.push([String(i + 1), x.name + (x.alt && x.alt !== x.name ? ' (' + x.alt + ')' : ''), x.shopRev ? vnd(x.shopRev) : 'không đọc được', vnd(x.rev), x.vidRev ? vnd(x.vidRev) : 'không đọc được', String(x.score || 0), String(x.n), x.top, stt]);
    }
    // gom theo từ khóa: khi đủ số thương hiệu vừa tạo đã chép lời xong thì nhắn Telegram một lần
    await chrome.storage.local.set({ kwBatch: created > 0 ? { kw, total: created, done: [] } : null });
    const item = { title: 'Kalodata: Top ' + NB + ' thương hiệu của từ khóa "' + kw + '" (' + market + ')', kind: 'shop', market, period: '30 ngày gần nhất', columns: ['#', 'Thương hiệu / cửa hàng', 'Doanh thu cửa hàng (30 ngày)', 'Doanh thu sản phẩm thuộc từ khóa', 'Doanh thu từ video (30 ngày)', 'Điểm (trên 100)', 'Số SP trong top ' + n, 'SP dẫn đầu', 'Trạng thái'], rows,
      notes: 'Cách chọn: lấy ' + n + ' sản phẩm doanh thu cao nhất của từ khóa "' + kw + '" trên Kalodata, xác định các cửa hàng bán chúng, rồi chấm điểm mỗi cửa hàng trên 100: 50 điểm theo doanh thu từ các sản phẩm thuộc từ khóa (bán đúng ngành), 50 điểm theo doanh thu từ video của cửa hàng (bảng Xếp hạng cửa hàng của Kalodata, 30 ngày), mỗi phần so với cửa hàng cao nhất. Bằng điểm thì cửa hàng doanh thu lớn hơn đứng trên. ' + NB + ' cửa hàng đứng đầu được tự tạo thư mục thương hiệu và chạy lại quy trình quét (top 10 video, 2 sản phẩm mạnh nhất, gắn video, chép lời). Số liệu Kalodata là ước tính.' + (warn.length ? ' Cảnh báo: ' + warn.join('; ') + '.' : ''), by: 'Tiện ích Chrome', status: 'scanned', jobId: job.id };
    await api('kalo_put', { item });
    await api('scan_done', { id: job.id, result: { adCount: rank.length, kalo: true }, log: 'OK: ' + rank.length + ' cửa hàng, tạo ' + picks.length + ' việc quét' });
    await cleanupOldErrors(job);
    if (k.newOnly) {
      const msg = created ? 'Quét hằng tuần, từ khóa "' + kw + '": thêm đối thủ mới ' + picks.map((x) => x.name).join(', ') : 'Quét hằng tuần, từ khóa "' + kw + '": các thương hiệu mạnh nhất đều đã có thư mục, tuần này không thêm đối thủ mới.';
      await api('kalo_auto_put', { auto: { lastLog: msg } }).catch(() => {});
      if (created) await tg('✅ <b>Đối thủ mới tuần này</b> (từ khóa "' + tgEsc(kw) + '"):\n' + picks.map((x) => '• ' + tgEsc(x.name) + ': ' + (x.score || 0) + '/100 điểm, doanh thu từ video ' + (x.vidRev ? vnd(x.vidRev) : '?') + ', doanh thu SP thuộc từ khóa ' + vnd(x.rev)).join('\n') + '\nĐang quét top 10 video và 2 sản phẩm; chép lời xong sẽ nhắn dòng lệnh cho Claude.');
      if (!created) await api('playbook_notify', { text: 'ℹ️ ' + msg + ' Thêm từ khóa khác trong phần "Quét tự động hằng tuần" để tìm đối thủ mới.' }).catch(() => {});
    }
    await log('Từ khóa "' + kw + '": ' + picks.map((x) => x.name + ' ' + vnd(x.shopRev)).join(' | '));
    await prog(4, 'Xong. Đã chọn: ' + picks.map((x) => x.name).join(', ') + '. Thư mục nằm ở tab Thương hiệu.', 1, 1);
  } catch (e) {
    await log('LỖI khám phá: ' + e.message);
    if (k.newOnly && !LOGIN_ERR.test(e.message)) await tg('⚠️ <b>Quét tự động lỗi</b> khi tìm đối thủ mới (từ khóa "' + tgEsc(kw) + '"): ' + tgEsc(e.message).slice(0, 300) + '\nBấm "Chạy lại" ở tab Kalodata trên trang Quét.');
    try { await api('scan_done', { id: job.id, error: e.message }); } catch (_) { /* bỏ qua */ }
    if (LOGIN_ERR.test(e.message)) await onLoginWall(job);
  } finally {
    for (const x of opened) { await dbgDetach(x); await chrome.tabs.remove(x).catch(() => {}); }
  }
}

// ---------- Kalodata hết phiên: nhắn Telegram, và tự chạy lại các việc đã lỗi khi bạn đăng nhập xong ----------
const LOGIN_ERR = /hết phiên/;
// Thử để tiện ích Vidieu tự đăng nhập: mở lại trang Kalodata và chờ tối đa ~70 giây xem bảng đăng nhập có biến mất không.
let lastAutoRelogin = 0;
async function tryAutoRelogin() {
  if (Date.now() - lastAutoRelogin < 10 * 60000) return false; // mỗi 10 phút thử một lần
  lastAutoRelogin = Date.now();
  let t = null, ok = false;
  try {
    await log('Kalodata hết phiên: thử mở lại trang để Vidieu tự đăng nhập...');
    t = await scanTab({ url: 'https://www.kalodata.com/product?language=vi-VN&currency=VND&region=VN', active: true });
    await waitLoaded(t.id);
    for (let i = 0; i < 7 && !ok; i++) {
      await sleep(10000);
      const walled = await exec(t.id, pgLoginWall).catch(() => true);
      const masked = await exec(t.id, () => /\*{3,}/.test(document.body.innerText || '')).catch(() => false);
      ok = !walled && !masked;
    }
  } catch (e) { await log('Không thử đăng nhập lại được: ' + e.message); }
  if (t) { try { await chrome.tabs.remove(t.id); } catch (_) { /* bỏ qua */ } }
  return ok;
}
async function onLoginWall(job, noAuto) {
  try {
    if (!noAuto && await tryAutoRelogin()) {
      await api('scan_create', { job: { kind: 'kalo', title: job.title, country: job.country, kalo: job.kalo, by: 'Tiện ích (Vidieu tự đăng nhập lại, chạy lại)' } });
      await log('Kalodata đã tự đăng nhập lại (Vidieu): tự chạy lại việc "' + String(job.title).slice(0, 50) + '".');
      tick();
      return;
    }
  } catch (e) { await log('Lỗi khi thử tự đăng nhập: ' + e.message); }
  try {
    const st = await chrome.storage.local.get({ waitLogin: null });
    const w = st.waitLogin || { jobs: [], notifiedAt: 0 };
    if (!w.jobs.some((x) => x.title === job.title)) w.jobs.push({ title: job.title, country: job.country, kalo: job.kalo });
    const now = Date.now();
    if (now - (w.notifiedAt || 0) > 30 * 60000) { // tối đa một tin mỗi 30 phút
      w.notifiedAt = now;
      const esc = (s) => String(s || '').replace(/[<>&]/g, ' ').trim();
      await api('playbook_notify', { text: '⚠️ <b>Kalodata đã hết phiên</b> trên Chrome quét.\nMở Chrome, bấm tiện ích Vidieu rồi "Đăng nhập" (hoặc đăng nhập kalodata.com). Đăng nhập xong tiện ích sẽ tự chạy lại:\n' + w.jobs.map((x) => '• ' + esc(x.title)).join('\n') });
      await log('Kalodata hết phiên: đã nhắn Telegram, sẽ tự chạy lại khi đăng nhập xong.');
    }
    await chrome.storage.local.set({ waitLogin: w });
  } catch (e) { await log('Không lưu được việc chờ đăng nhập: ' + e.message); }
}
let resuming = false;
async function resumeAfterLogin(tabId) {
  if (resuming || busy) return;
  const st = await chrome.storage.local.get({ waitLogin: null });
  if (!st.waitLogin || !st.waitLogin.jobs || !st.waitLogin.jobs.length) return;
  resuming = true;
  try {
    await sleep(4000);
    if (busy) return;
    const walled = await exec(tabId, pgLoginWall).catch(() => true);
    const masked = await exec(tabId, () => /\*{3,}/.test(document.body.innerText || '')).catch(() => false);
    if (walled || masked) return; // vẫn chưa đăng nhập
    const w = st.waitLogin;
    await chrome.storage.local.set({ waitLogin: null });
    for (const j of w.jobs) { await api('scan_create', { job: { kind: 'kalo', title: j.title, country: j.country, kalo: j.kalo, by: 'Tiện ích (tự chạy lại sau đăng nhập)' } }); }
    await log('Kalodata đã đăng nhập lại: tự chạy lại ' + w.jobs.length + ' việc.');
    try { await api('playbook_notify', { text: '✅ Kalodata đã đăng nhập lại, đang tự chạy lại ' + w.jobs.length + ' việc.' }); } catch (_) { /* bỏ qua */ }
    tick();
  } catch (e) { await log('Lỗi tự chạy lại sau đăng nhập: ' + e.message); }
  finally { resuming = false; }
}
chrome.tabs.onUpdated.addListener((tabId, ch, tab) => { if (ch.status === 'complete' && /^https:\/\/www\.kalodata\.com\//.test((tab && tab.url) || '')) resumeAfterLogin(tabId); });

// ---------- chạy một việc ----------
// Kalodata có lúc tự đổi sang hiện tiền đô la (sau khi đăng nhập lại): số sẽ sai đơn vị, nên dừng và báo thay vì ghi đè dữ liệu cũ.
const CUR_ERR = 'Kalodata đang hiện tiền đô la ($) thay vì đồng (₫). Vào kalodata.com, đổi tiền tệ sang VND (góc trên bên phải), rồi chạy lại. Dữ liệu cũ được giữ nguyên.';
function assertVND(cells) { if ((cells || []).some((x) => /^\s*(US)?\$/.test(String(x || '')))) throw new Error(CUR_ERR); }
function parseNum(s) {
  s = String(s || '').replace(/[₫$\s]/g, '').toLowerCase();
  const m = /^([\d.]*\d(?:,\d+)?)\s*(tỉ|tr|k|m|b)?$/.exec(s); if (!m) return 0;
  let n = parseFloat(m[1].replace(/\./g, '').replace(',', '.'));
  const u = { 'tỉ': 1e9, tr: 1e6, k: 1e3, m: 1e6, b: 1e9 }[m[2]] || 1;
  return n * u;
}
function vnd(n) { return n >= 1e9 ? '₫' + (n / 1e9).toFixed(2).replace('.', ',') + ' tỉ' : '₫' + (n / 1e6).toFixed(1).replace('.', ',') + 'tr'; }
function parseContent(txt) {
  let sec = 0; const m = /^(?:(\d+)m\s*)?(\d+)s\s+/.exec(txt);
  let rest = txt; if (m) { sec = (m[1] ? +m[1] * 60 : 0) + +m[2]; rest = txt.slice(m[0].length); }
  rest = rest.replace(/\s*(AD\s*)?Công cụ video\s*$/i, '').replace(/\s+AD\s*$/i, '').trim();
  return { sec, caption: rest };
}
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }

async function runJob(job) {
  const k = job.kalo || {}, market = (k.market || 'VN').toUpperCase(), name = k.keyword || '', N = Math.min(Number(k.rows) || 10, 20);
  await log('Nhận việc: ' + job.title);
  const prog = (step, msg) => api('scan_progress', { id: job.id, step, total: 2, msg }).catch(() => {});
  await prog(1, 'Tìm cửa hàng "' + name + '" trên Kalodata');
  const opened = [];
  let shopTab = null;
  try {
    // 1. tìm shop
    const before = new Set((await chrome.tabs.query({})).map((t) => t.id));
    const st = await scanTab({ url: 'https://www.kalodata.com/shop?language=vi-VN&currency=VND&region=' + market, active: true });
    try { await chrome.windows.update(st.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
    opened.push(st.id); await waitLoaded(st.id); await sleep(2500); await dbgAttach(st.id);
    await exec(st.id, pgDismissPopups).catch(() => 0);
    const s1 = await exec(st.id, pgWaitSearch);
    if (!s1 || !s1.ok) throw new Error('Không thấy ô tìm shop trên Kalodata (đã đăng nhập chưa?). ' + JSON.stringify(s1 && s1.placeholders));
    if (await exec(st.id, pgLoggedOut).catch(() => false)) throw new Error('Kalodata đã hết phiên đăng nhập trên Chrome này (thấy trang đăng nhập hoặc số liệu bị ẩn). Đăng nhập lại rồi chạy lại.');
    // Ứng viên tên tìm shop: tên chính, tên phụ, bỏ phần trong ngoặc, 3 từ đầu, 2 từ đầu (không trùng nhau)
    const cleanName = String(name).replace(/[\(\[][^\)\]]*[\)\]]/g, ' ').replace(/\s+/g, ' ').trim();
    const words = cleanName.split(' ');
    const nameCands = [...new Set([name, k.alt, cleanName, words.slice(0, 3).join(' '), words.slice(0, 2).join(' ')].map((x) => String(x || '').trim()).filter((x) => x.length >= 3))];
    const typeSearch = async (txt) => { const v = await exec(st.id, pgSetSearch, [txt]).catch(() => null); if (v !== txt) await cmd(st.id, 'Input.insertText', { text: txt }); await sleep(400); await pressKey(st.id, 'Enter', 'Enter', 13, '\r'); await sleep(3500); await exec(st.id, pgDismissPopups).catch(() => 0); };
    const findRow = async (txt) => { let r = null; for (let w = 0; w < 4; w++) { r = await exec(st.id, pgFindShopRow, [txt]).catch(() => null); if (r && r.cands && r.cands[0]) break; await sleep(2000); } return r; };
    await typeSearch(name);
    let fr = await findRow(name);
    for (const alt2 of nameCands) {
      if (fr && fr.cands && fr.cands[0]) break;
      if (alt2 === name) continue;
      await log('Tên chính chưa khớp shop nào, thử tên khác: "' + alt2 + '"');
      await exec(st.id, pgWaitSearch);
      await typeSearch(alt2);
      fr = await findRow(alt2);
    }
    const pick = fr && fr.cands && fr.cands[0];
    if (!pick && await exec(st.id, pgLoggedOut).catch(() => false)) throw new Error('Kalodata đã hết phiên đăng nhập trên Chrome này (kết quả tìm shop bị ẩn hoặc hiện trang đăng nhập). Đăng nhập lại rồi chạy lại.');
    if (!pick) throw new Error('Không tìm thấy shop "' + name + '" trong kết quả (' + (fr ? fr.all : 0) + ' dòng).');
    if (pick.masked) throw new Error('Kalodata đang ẩn số liệu (chưa đăng nhập hoặc hết phiên). Đăng nhập Kalodata trên Chrome này rồi gửi lại.');
    await log('Chọn shop: ' + pick.name + (pick.exact ? ' (trùng tên)' : ' (gần đúng)'));
    await prog(2, 'Quét top ' + N + ' video của "' + pick.name + '"');
    await clickAt(st.id, pick.x, pick.y);
    // trang chi tiết có thể mở ở tab mới HOẶC ngay trong tab tìm kiếm
    let detail = null, seenUrls = [];
    for (let i = 0; i < 30 && !detail; i++) {
      await sleep(500);
      if (i === 12) { // chưa thấy: thử bấm lại bằng sự kiện trong trang
        try { await exec(st.id, (x, y) => { const e = document.elementFromPoint(x, y); if (e) { e.dispatchEvent(new MouseEvent('click', { bubbles: true })); const a = e.closest('a'); if (a) a.click(); } }, [pick.x, pick.y]); } catch (_) { /* tab đã đổi */ }
      }
      const ts = await chrome.tabs.query({});
      seenUrls = ts.filter((t) => /kalodata/.test(t.url || t.pendingUrl || '')).map((t) => (t.url || t.pendingUrl || '').replace(/\?.*$/, ''));
      detail = ts.find((t) => /kalodata\.com\/shop\/detail/.test(t.url || t.pendingUrl || '') && (!before.has(t.id) || t.id === st.id)) || null;
    }
    if (!detail) throw new Error('Không mở được trang chi tiết shop (vị trí bấm ' + Math.round(pick.x) + ',' + Math.round(pick.y) + '; các tab Kalodata: ' + seenUrls.join(' | ') + ').');
    const m = /[?&]id=(\d+)/.exec(detail.url || detail.pendingUrl || '');
    if (!m) throw new Error('Không đọc được mã shop từ địa chỉ.');
    const shopId = m[1]; shopTab = detail.id; if (!opened.includes(shopTab)) opened.push(shopTab);
    if (detail.id !== st.id) { await dbgDetach(st.id); await chrome.tabs.remove(st.id).catch(() => {}); }
    // shop này đã có thư mục thương hiệu (cùng mã shop): không tạo thư mục thứ hai, chuyển sang cập nhật thư mục cũ
    const sameShop = ((await api('kalo_list', {})).items || []).find((x) => x.kind === 'brandvideo' && !x.parent && String(x.shopId || '') === String(shopId));
    if (sameShop) {
      await log('Shop "' + (sameShop.brand || sameShop.title) + '" đã có thư mục, không tạo thư mục mới: chuyển sang cập nhật top 10 của thư mục cũ.');
      await api('scan_done', { id: job.id, result: { adCount: 0, kalo: true }, log: 'Shop đã có thư mục "' + (sameShop.brand || '') + '": chuyển sang cập nhật thư mục cũ, không tạo thư mục mới' });
      redirectRefresh = sameShop.id;
      return;
    }

    // 2. trang shop có khoảng thời gian rõ ràng (30 ngày, kết thúc hôm qua)
    const end = new Date(Date.now() - 86400000), start = new Date(end.getTime() - 29 * 86400000);
    const period = '30 ngày (' + start.getDate() + '/' + (start.getMonth() + 1) + '–' + end.getDate() + '/' + (end.getMonth() + 1) + '/' + end.getFullYear() + ')';
    const url = 'https://www.kalodata.com/shop/detail?id=' + shopId + '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + encodeURIComponent(JSON.stringify([ymd(start), ymd(end)])) + '&cateValue=' + encodeURIComponent('[]');
    await chrome.tabs.update(shopTab, { url }); await sleep(1500); await waitLoaded(shopTab); await sleep(2500);
    await dbgAttach(shopTab);
    const brandName = pick.name;

    // 3. tab Video & Quảng cáo, bảng top
    let ok = false;
    for (let i = 0; i < 6 && !ok; i++) { ok = await exec(shopTab, pgClickVideoTab); if (!ok) await sleep(1500); }
    if (!ok) throw new Error('Không thấy tab "Video & Quảng cáo" của shop.');
    const cnt = await exec(shopTab, pgWaitVideoTable);
    if (!cnt) throw new Error('Shop "' + brandName + '" không có video ra doanh thu trong 30 ngày (bảng Video & Quảng cáo trống hoặc không tải được). Thường gặp ở shop bán chủ yếu qua LIVE hoặc affiliate; hãy chọn thương hiệu khác.');
    let rows = await exec(shopTab, pgReadRows);
    const revs = rows.map((r) => parseNum(r[3]));
    const sorted = revs.every((v, i) => i === 0 || revs[i - 1] >= v);
    if (!sorted) { await exec(shopTab, pgSortRevenueDesc); await sleep(3000); await exec(shopTab, pgWaitVideoTable); rows = await exec(shopTab, pgReadRows); }
    assertVND(rows.map((r) => r[3]));
    rows = rows.slice(0, N);
    if (!rows.some((r) => parseNum(r[3]) > 0)) throw new Error('Shop "' + brandName + '" có video trong 30 ngày nhưng tất cả đều doanh thu ₫0 (doanh thu chủ yếu đến từ LIVE, mall hoặc video đăng ngoài khoảng thời gian). Không có top video để học, hãy chọn shop khác.');
    await log('Đọc được ' + rows.length + ' video của "' + brandName + '".');

    // 4. mã video từng hàng (mở cửa sổ phát, đóng bằng phím Escape thật)
    const vids = [], urls = []; const seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      let r = await exec(shopTab, pgOpenVideo, [i]);
      if (r && r.id && seen.has(r.id)) r = { id: '', why: 'trùng video trước (cửa sổ chưa đóng)' };
      if (r && r.id) seen.add(r.id);
      vids.push(r && r.id || ''); urls.push(r && r.url || ''); await rememberMp4(r && r.id, r && r.url);
      for (let t = 0; t < 4; t++) { await pressKey(shopTab, 'Escape', 'Escape', 27); await sleep(700); if (!(await exec(shopTab, pgHasVideoModal))) break; }
    }
    await dbgDetach(shopTab);
    await log('Lấy được mã ' + vids.filter(Boolean).length + '/' + rows.length + ' video.');

    // 5. dựng bảng và số liệu tổng hợp, đẩy lên web
    const dateRange = '[' + JSON.stringify([ymd(start), ymd(end)]).slice(1, -1) + ']';
    const out = rows.map((r, i) => {
      const c = parseContent(r[1]);
      const linkKalo = vids[i] ? 'https://www.kalodata.com/video/detail?id=' + vids[i] + '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + encodeURIComponent(dateRange) : '';
      const link = vids[i] ? '[Kalodata](' + linkKalo + ') · [TikTok](https://www.tiktok.com/@_/video/' + vids[i] + ')' : 'Chưa lấy được link (video có thể bị ẩn hoặc xóa)';
      return { rev: parseNum(r[3]), views: parseNum(r[4]), sold: parseNum(r[5]), row: [String(i + 1), r[3], r[4], r[5], r[6], String(c.sec), c.caption, link] };
    });
    const tot = out.reduce((a, x) => a + x.rev, 0) || 1;
    const top3 = out.slice(0, 3).reduce((a, x) => a + x.rev, 0);
    const price = out.filter((x) => x.sold > 0).map((x) => x.rev / x.sold);
    const notes = 'SỐ LIỆU TỰ ĐỘNG (tiện ích Chrome quét ' + new Date().toLocaleString('vi-VN') + '). Tổng ' + out.length + ' video: ' + vnd(tot) + '. Video số 1 chiếm ' + (out[0].rev / tot * 100).toFixed(1) + '%, top 3 chiếm ' + (top3 / tot * 100).toFixed(1) + '%.' +
      (price.length ? ' Giá trung bình trên mỗi đơn từ ' + vnd(Math.min.apply(null, price)) + ' đến ' + vnd(Math.max.apply(null, price)) + '.' : '') +
      '\nBản chiến lược (angle, format, tầng nhận thức, offer, khoảng trống, 3 hướng test) và phân tích chi tiết từng video sẽ được điền khi Claude chạy phân tích (tác vụ định kỳ). Doanh thu Kalodata là ước tính.';
    const id = 'kalo_' + job.id;
    const item = { id, title: 'Top ' + out.length + ' video ra tiền: ' + brandName + ' (' + market + ')', kind: 'brandvideo', brand: brandName, market, period,
      columns: ['#', 'Doanh thu', 'Lượt xem', 'Lượt bán', 'Ngày đăng', 'Giây', 'Caption', 'Link'], rows: out.map((x) => x.row), notes, by: 'Tiện ích Chrome',
      status: 'scanned', jobId: job.id, shopId, vids, frames: vids.map(() => 0), details: vids.map(() => null) };
    await api('kalo_put', { item });
    await api('scan_done', { id: job.id, result: { adCount: out.length, kalo: true }, log: 'OK: ' + out.length + ' video, ' + vids.filter(Boolean).length + ' có mã video' });
    await cleanupOldErrors(job);
    await log('Đã đẩy bảng lên web: ' + item.title);
    await setPipe('scan', 'running', 'Đã quét thương hiệu, đang quét 2 sản phẩm mạnh nhất...');

    // 6. khung hình video (tải mp4, cắt ảnh), đẩy lên web
    await ensureOffscreen();
    await setRefererRule();
    const frames = vids.map(() => 0);
    const maxRevB = Math.max(0, ...out.map((x) => x.rev));
    for (let i = 0; i < vids.length; i++) {
      if (!urls[i]) continue;
      if (i >= 5 && maxRevB > 0 && out[i].rev < maxRevB * 0.05) { await log('Video ' + (i + 1) + ': doanh thu dưới 5% video số 1, bỏ qua khung hình.'); continue; }
      try {
        const r = await chrome.runtime.sendMessage({ type: 'frames', url: urls[i] });
        if (r && r.frames && r.frames.length) {
          await api('kalo_frames_put', { id, index: i, frames: r.frames, duration: r.duration });
          frames[i] = r.frames.length;
          await api('kalo_patch', { id, frames });
          await log('Video ' + (i + 1) + ': ' + r.frames.length + ' khung hình');
        } else { await log('Video ' + (i + 1) + ': không tách được khung hình (' + (r && r.error || 'không rõ') + ')'); }
      } catch (e) { await log('Video ' + (i + 1) + ': lỗi khung hình ' + e.message); }
    }
    await api('kalo_patch', { id, frames, status: 'frames' });
    await log('Xong: ' + item.title);
    for (const t of opened) { await dbgDetach(t); await chrome.tabs.remove(t).catch(() => {}); }
    opened.length = 0;
    await scanProducts({ shopId, market, brandName, parentId: id, jobId: job.id });
    try { await shopMetaOne({ id, shopId, market, brand: brandName }); } catch (_) { /* bỏ qua */ }
  } catch (e) {
    await log('LỖI: ' + e.message);
    try { await api('scan_done', { id: job.id, error: e.message }); } catch (_) { /* bỏ qua */ }
    if (LOGIN_ERR.test(e.message)) await onLoginWall(job);
  } finally {
    for (const t of opened) { await dbgDetach(t); await chrome.tabs.remove(t).catch(() => {}); }
  }
}

// ---------- quét 2 sản phẩm mạnh nhất của thương hiệu, mỗi sản phẩm 10 video ra tiền ----------
function pgClickTab(label) {
  const els = [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim() === label && !e.closest('table') && e.getBoundingClientRect().top > 60 && e.getBoundingClientRect().width > 0);
  if (!els.length) return false;
  els.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
  els[0].dispatchEvent(new MouseEvent('click', { bubbles: true }));
  return true;
}
function pgFindProductTable() {
  const ts = [...document.querySelectorAll('table')].filter((t) => /Thông tin sản phẩm/.test(t.innerText));
  for (const t of ts) {
    const rows = [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText));
    if (rows.length) return rows;
  }
  return [];
}
function pgWaitProductTable() {
  return new Promise((res) => {
    const t0 = Date.now();
    (function f() {
      const n = window.__findP ? 0 : 0; void n;
      const ts = [...document.querySelectorAll('table')].filter((t) => /Thông tin sản phẩm/.test(t.innerText));
      let c = 0; ts.forEach((t) => { c += [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText)).length; });
      if (c) return res(c);
      if (Date.now() - t0 > 25000) return res(0);
      setTimeout(f, 500);
    })();
  });
}
function pgReadProducts() {
  const ts = [...document.querySelectorAll('table')].filter((t) => /Thông tin sản phẩm/.test(t.innerText));
  for (const t of ts) {
    const rows = [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText));
    if (rows.length) return rows.map((r) => [...r.querySelectorAll('td')].map((td) => td.innerText.replace(/\s+/g, ' ').trim().slice(0, 300)));
  }
  return [];
}
function pgProductRow(i) {
  const ts = [...document.querySelectorAll('table')].filter((t) => /Thông tin sản phẩm/.test(t.innerText));
  for (const t of ts) {
    const rows = [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText));
    if (!rows.length) continue;
    const r = rows[i]; if (!r) return null;
    r.scrollIntoView({ block: 'center' });
    const leaves = [...r.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim().length > 8 && !/^[₫\d.,\s]+(tỉ|tr|k)?$/.test(e.textContent.trim()));
    leaves.sort((a, b) => b.textContent.length - a.textContent.length);
    const e = leaves[0]; if (!e) return null;
    const b = e.getBoundingClientRect();
    return { name: e.textContent.trim(), x: b.left + Math.min(b.width / 2, 120), y: b.top + b.height / 2 };
  }
  return null;
}
// bảng video trên trang sản phẩm không có cột "Sản phẩm": chèn ô rỗng để giống trang shop
const fixRow = (r) => (r.length === 6 ? [r[0], r[1], '', r[2], r[3], r[4], r[5]] : r);

async function scanProducts(opt) {
  const { shopId, market, brandName, parentId, jobId } = opt, N = 10;
  const opened = [];
  const end = new Date(Date.now() - 86400000), start = new Date(end.getTime() - 29 * 86400000);
  const range = encodeURIComponent(JSON.stringify([ymd(start), ymd(end)]));
  const period = '30 ngày (' + start.getDate() + '/' + (start.getMonth() + 1) + '–' + end.getDate() + '/' + (end.getMonth() + 1) + '/' + end.getFullYear() + ')';
  const common = '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + range;
  try {
    const shopUrl = 'https://www.kalodata.com/shop/detail?id=' + shopId + common + '&cateValue=' + encodeURIComponent('[]');
    const t = await scanTab({ url: shopUrl, active: true }); const shopTab = t.id; opened.push(shopTab);
    try { await chrome.windows.update(t.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
    await waitLoaded(shopTab); await sleep(3000); await dbgAttach(shopTab);
    let ok = false;
    for (let i = 0; i < 6 && !ok; i++) { ok = await exec(shopTab, pgClickTab, ['Sản phẩm']); if (!ok) await sleep(1500); }
    if (!ok) throw new Error('Không thấy tab "Sản phẩm" của shop.');
    if (!(await exec(shopTab, pgWaitProductTable))) throw new Error('Bảng sản phẩm không tải được (đã đăng nhập Kalodata chưa?).');
    await sleep(1500);
    const prods = await exec(shopTab, pgReadProducts);
    const withRev = prods.map((cells, i) => { const ri = cells.findIndex((c) => /^₫/.test(c)); return { i, cells, rev: ri >= 0 ? parseNum(cells[ri]) : 0, ri }; });
    withRev.sort((a, b) => b.rev - a.rev);
    const top = withRev.slice(0, 2);
    await log('Sản phẩm mạnh nhất (doanh thu 30 ngày): ' + top.map((p) => vnd(p.rev)).join(' và '));
    let n = 0;
    for (const p of top) {
      n++;
      const info = await exec(shopTab, pgProductRow, [p.i]);
      if (!info) { await log('Sản phẩm ' + n + ': không tìm thấy hàng để bấm.'); continue; }
      const before = new Set((await chrome.tabs.query({})).map((x) => x.id));
      await sleep(600); await clickAt(shopTab, info.x, info.y);
      let pt = null;
      for (let i = 0; i < 24 && !pt; i++) { await sleep(500); pt = (await chrome.tabs.query({})).find((x) => !before.has(x.id) && /kalodata\.com\/product\/detail/.test(x.url || x.pendingUrl || '')) || null; }
      if (!pt) { await log('Sản phẩm ' + n + ': không mở được trang sản phẩm.'); continue; }
      opened.push(pt.id);
      const pm = /[?&]id=(\d+)/.exec(pt.url || pt.pendingUrl || '');
      if (!pm) { await log('Sản phẩm ' + n + ': không đọc được mã sản phẩm.'); continue; }
      const productId = pm[1];
      await chrome.tabs.update(pt.id, { url: 'https://www.kalodata.com/product/detail?id=' + productId + common, active: true });
      try { await chrome.windows.update(pt.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
      await sleep(1500); await waitLoaded(pt.id); await sleep(3000); await dbgAttach(pt.id);
      let vt = await exec(pt.id, pgWaitVideoTable);
      for (let i = 0; i < 4 && !vt; i++) { await exec(pt.id, pgClickVideoTab); vt = await exec(pt.id, pgWaitVideoTable); }
      if (!vt) { await log('Sản phẩm ' + n + ': bảng video không tải được.'); continue; }
      let rows = (await exec(pt.id, pgReadRows)).map(fixRow);
      const revs = rows.map((x) => parseNum(x[3]));
      if (!revs.every((v, i) => i === 0 || revs[i - 1] >= v)) { await exec(pt.id, pgSortRevenueDesc); await sleep(3000); await exec(pt.id, pgWaitVideoTable); rows = (await exec(pt.id, pgReadRows)).map(fixRow); }
      assertVND(rows.map((r) => r[3]));
      rows = rows.slice(0, N);
      if (!rows.some((r) => parseNum(r[3]) > 0)) { await log('Sản phẩm ' + n + ': mọi video đều doanh thu ₫0, bỏ qua (không tạo thư mục).'); await dbgDetach(pt.id); await chrome.tabs.remove(pt.id).catch(() => {}); continue; }
      await log('Sản phẩm ' + n + ': đọc được ' + rows.length + ' video.');
      const vids = [], urls = []; const seen = new Set();
      for (let i = 0; i < rows.length; i++) {
        let r = await exec(pt.id, pgOpenVideo, [i]);
        if (r && r.id && seen.has(r.id)) r = { id: '', why: 'trùng video trước' };
        if (r && r.id) seen.add(r.id);
        vids.push(r && r.id || ''); urls.push(r && r.url || ''); await rememberMp4(r && r.id, r && r.url);
        for (let k = 0; k < 6; k++) { await pressKey(pt.id, 'Escape', 'Escape', 27); await sleep(800); if (!(await exec(pt.id, pgHasVideoModal))) break; }
      }
      await dbgDetach(pt.id); await chrome.tabs.remove(pt.id).catch(() => {});
      await log('Sản phẩm ' + n + ': lấy được mã ' + vids.filter(Boolean).length + '/' + rows.length + ' video.');
      const dateRange = '[' + JSON.stringify([ymd(start), ymd(end)]).slice(1, -1) + ']';
      const out = rows.map((r, i) => {
        const c = parseContent(r[1]);
        const lk = vids[i] ? '[Kalodata](https://www.kalodata.com/video/detail?id=' + vids[i] + '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + encodeURIComponent(dateRange) + ') · [TikTok](https://www.tiktok.com/@_/video/' + vids[i] + ')' : 'Chưa lấy được link (video có thể bị ẩn hoặc xóa)';
        return { rev: parseNum(r[3]), sold: parseNum(r[5]), row: [String(i + 1), r[3], r[4], r[5], r[6], String(c.sec), c.caption, lk] };
      });
      const tot = out.reduce((a, x) => a + x.rev, 0) || 1, top3 = out.slice(0, 3).reduce((a, x) => a + x.rev, 0);
      const pname = info.name;
      const soldCell = p.cells[p.ri + 1] || '', aovCell = p.cells[p.ri + 2] || '';
      const notes = 'SỐ LIỆU TỰ ĐỘNG (tiện ích Chrome quét ' + new Date().toLocaleString('vi-VN') + '). Sản phẩm: ' + pname + '. Doanh thu sản phẩm 30 ngày: ' + p.cells[p.ri] + '. Tổng ' + out.length + ' video: ' + vnd(tot) + '. Video số 1 chiếm ' + (out[0] ? (out[0].rev / tot * 100).toFixed(1) : 0) + '%, top 3 chiếm ' + (top3 / tot * 100).toFixed(1) + '%.\nBản chiến lược của sản phẩm và phân tích chi tiết từng video sẽ được điền khi Claude chạy phân tích.';
      const id = parentId + '_p' + n;
      const item = { id, parent: parentId, productName: pname, productRank: n, productStats: { rev: p.cells[p.ri] || '', sold: soldCell, aov: aovCell },
        title: 'Sản phẩm ' + n + ': ' + pname.slice(0, 80), kind: 'brandvideo', brand: brandName, market, period,
        columns: ['#', 'Doanh thu', 'Lượt xem', 'Lượt bán', 'Ngày đăng', 'Giây', 'Caption', 'Link'], rows: out.map((x) => x.row), notes, by: 'Tiện ích Chrome',
        status: 'scanned', jobId: jobId || '', shopId: '', vids, frames: vids.map(() => 0), details: vids.map(() => null) };
      await api('kalo_put', { item });
      await log('Đã đẩy thư mục sản phẩm ' + n + ' lên web.');
      await ensureOffscreen(); await setRefererRule();
      const frames = vids.map(() => 0);
      const maxRevP = Math.max(0, ...out.map((x) => x.rev));
      for (let i = 0; i < vids.length; i++) {
        if (!urls[i]) continue;
        if (i >= 5 && maxRevP > 0 && out[i].rev < maxRevP * 0.05) { await log('SP' + n + ' video ' + (i + 1) + ': doanh thu dưới 5% video số 1, bỏ qua khung hình.'); continue; }
        try {
          const r = await chrome.runtime.sendMessage({ type: 'frames', url: urls[i] });
          if (r && r.frames && r.frames.length) { await api('kalo_frames_put', { id, index: i, frames: r.frames, duration: r.duration }); frames[i] = r.frames.length; await api('kalo_patch', { id, frames }); await log('SP' + n + ' video ' + (i + 1) + ': ' + r.frames.length + ' khung hình'); }
          else await log('SP' + n + ' video ' + (i + 1) + ': không tách được khung hình (' + (r && r.error || 'không rõ') + ')');
        } catch (e) { await log('SP' + n + ' video ' + (i + 1) + ': lỗi khung hình ' + e.message); }
      }
      await api('kalo_patch', { id, frames, status: 'frames' });
      await exec(shopTab, () => true).catch(() => {});
    }
    await log('Quét sản phẩm xong cho "' + brandName + '".');
  } catch (e) { await log('LỖI quét sản phẩm: ' + e.message); }
  finally { for (const t of opened) { await dbgDetach(t); await chrome.tabs.remove(t).catch(() => {}); } }
}

async function productsAll(onlyId) {
  await log('Nhận lệnh quét sản phẩm.');
  if (busy) { await log('Đang bận, bấm lại sau ít phút.'); return; }
  const c = await cfg();
  if (!c.pass || !c.enabled) { await log('Chưa nhập mật khẩu hoặc đang tắt tự quét.'); return; }
  busy = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    const r = await api('kalo_list', {});
    const all = (r.items || r.list || r || []);
    const items = all.filter((x) => x && x.kind === 'brandvideo' && x.shopId && !x.parent && (!onlyId || x.id === onlyId));
    for (const it of items) {
      if (all.some((x) => x && x.parent === it.id)) { await log('Đã có thư mục sản phẩm: ' + it.brand); continue; }
      await scanProducts({ shopId: it.shopId, market: (it.market || 'VN').toUpperCase(), brandName: it.brand || it.title, parentId: it.id, jobId: it.jobId });
    }
  } catch (e) { await log('LỖI: ' + e.message); }
  finally { clearInterval(ka); busy = false; }
}

// ---------- thông tin shop: ảnh, ngành hàng, doanh thu 30 ngày, 3 sản phẩm bán chạy (để hiện ở bảng thương hiệu) ----------
function pgBgUrl(e) { const m = /url\(["']?([^"')]+)["']?\)/.exec(getComputedStyle(e).backgroundImage || ''); return m ? m[1] : ''; }
function pgShopHead() {
  const bgu = (e) => { const m = /url\(["']?([^"')]+)["']?\)/.exec(getComputedStyle(e).backgroundImage || ''); return m ? m[1] : ''; };
  const out = { avatar: '', rev: '' };
  const els = [...document.querySelectorAll('div,span,img')].filter((e) => { const b = e.getBoundingClientRect(); return b.top > 30 && b.top < 300 && b.width >= 34 && b.width <= 150 && (e.tagName === 'IMG' ? (e.src && !/^data:/.test(e.src)) : bgu(e)); });
  els.sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
  if (els[0]) out.avatar = els[0].tagName === 'IMG' ? els[0].src : bgu(els[0]);
  const lab = [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim() === 'Doanh thu' && e.getBoundingClientRect().top > 150 && e.getBoundingClientRect().width > 0);
  lab.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top || a.getBoundingClientRect().left - b.getBoundingClientRect().left);
  for (const l of lab) {
    let e = l;
    for (let k = 0; k < 4 && e; k++, e = e.parentElement) { const tx = e.innerText || ''; const m = /₫\s?[\d.,]+\s?(?:tỉ|tr|k)?/.exec(tx); if (m && tx.length < 170 && /Mỗi ngày/.test(tx)) { out.rev = m[0].replace(/\s+/g, ''); break; } }
    if (out.rev) break;
  }
  return out;
}
function pgReadProductImgs() {
  const bgu = (e) => { const m = /url\(["']?([^"')]+)["']?\)/.exec(getComputedStyle(e).backgroundImage || ''); return m ? m[1] : ''; };
  const ts = [...document.querySelectorAll('table')].filter((t) => /Thông tin sản phẩm/.test(t.innerText));
  for (const t of ts) {
    const rows = [...t.querySelectorAll('tbody tr')].filter((r) => r.querySelectorAll('td').length >= 5 && /[₫$]/.test(r.innerText));
    if (rows.length) return rows.map((r) => {
      const im = [...r.querySelectorAll('img')].find((i) => i.src && !/^data:/.test(i.src) && i.getBoundingClientRect().width >= 24);
      if (im) return im.src;
      const d = [...r.querySelectorAll('div,span')].find((e) => e.getBoundingClientRect().width >= 24 && bgu(e));
      return d ? bgu(d) : '';
    });
  }
  return [];
}
function pgReadCats() {
  return new Promise((res) => {
    const findSel = () => [...document.querySelectorAll('*')].filter((e) => e.children.length === 0 && (e.textContent || '').trim() === 'Tất cả danh mục' && e.getBoundingClientRect().width > 0);
    let sel = findSel(), tries = 0;
    const go = () => {
    if (!sel.length) return res([]);
    const box = sel[0].closest('[class*="select"],[class*="Select"]') || sel[0].parentElement;
    const bb = box.getBoundingClientRect();
    const grab = () => { const o = new Map(); [...document.querySelectorAll('body *')].forEach((e) => { if (e.children.length) return; const t = (e.textContent || '').trim(); if (t.length < 2 || t.length > 70) return; const b = e.getBoundingClientRect(); if (b.width > 0 && b.top >= bb.bottom - 2 && b.top < bb.bottom + 420 && b.left >= bb.left - 30 && b.left < bb.left + 380) o.set(t, (o.get(t) || 0) + 1); }); return o; };
    const before = grab();
    ['mousedown', 'mouseup', 'click'].forEach((t) => box.dispatchEvent(new MouseEvent(t, { bubbles: true })));
    setTimeout(() => {
      const after = grab(), out = [];
      after.forEach((n, t) => { if (t !== 'Tất cả danh mục' && n > (before.get(t) || 0)) out.push(t); });
      document.body.click();
      res(out.slice(0, 8));
    }, 1200);
    };
    const wait = () => { sel = findSel(); if (sel.length || tries++ > 16) go(); else setTimeout(wait, 500); };
    wait();
  });
}
async function thumbData(url, size) {
  try {
    const r = await fetch(url, { credentials: 'omit' }); if (!r.ok) { lastThumbErr = 'HTTP ' + r.status + ' ' + (new URL(url).host); return ''; }
    const bmp = await createImageBitmap(await r.blob());
    const k = Math.min(1, size / Math.max(bmp.width, bmp.height)), w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
    const cv = new OffscreenCanvas(w, h), cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, w, h); cx.drawImage(bmp, 0, 0, w, h);
    const buf = new Uint8Array(await (await cv.convertToBlob({ type: 'image/jpeg', quality: 0.72 })).arrayBuffer());
    let bin = ''; for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 8192));
    return 'data:image/jpeg;base64,' + btoa(bin);
  } catch (e) { lastThumbErr = (e && e.message || String(e)).slice(0, 80); return ''; }
}
let lastThumbErr = '';
async function shopMetaTry(it) {
  const market = (it.market || 'VN').toUpperCase(), opened = [];
  const end = new Date(Date.now() - 86400000), start = new Date(end.getTime() - 29 * 86400000);
  const common = '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + encodeURIComponent(JSON.stringify([ymd(start), ymd(end)]));
  try {
    const t = await scanTab({ url: 'https://www.kalodata.com/shop/detail?id=' + it.shopId + common + '&cateValue=' + encodeURIComponent('[]'), active: true }); opened.push(t.id);
    try { await chrome.windows.update(t.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
    await waitLoaded(t.id); await sleep(4000); await dbgAttach(t.id);
    const head = (await exec(t.id, pgShopHead).catch(() => null)) || {};
    let ok = false;
    for (let i = 0; i < 6 && !ok; i++) { ok = await exec(t.id, pgClickTab, ['Sản phẩm']); if (!ok) await sleep(1500); }
    let products = [];
    if (ok && (await exec(t.id, pgWaitProductTable))) {
      await sleep(1200);
      const prods = (await exec(t.id, pgReadProducts).catch(() => [])) || [], imgs = (await exec(t.id, pgReadProductImgs).catch(() => [])) || [];
      const arr = prods.map((cells, i) => { const ri = cells.findIndex((c) => /^₫/.test(c)); const nm = cells.slice(0, 3).filter((c) => !/^[₫\d.,\s]+(tỉ|tr|k)?$/.test(c)).sort((a, b) => b.length - a.length)[0] || ''; return { i, name: nm.slice(0, 100), rev: ri >= 0 ? parseNum(cells[ri]) : 0, revTxt: ri >= 0 ? cells[ri] : '' }; });
      arr.sort((a, b) => b.rev - a.rev);
      for (const p of arr.slice(0, 3)) products.push({ name: p.name, rev: p.revTxt, img: imgs[p.i] ? await thumbData(imgs[p.i], 140) : '' });
    }
    const cats = (await exec(t.id, pgReadCats).catch(() => [])) || [];
    const meta = { at: Date.now(), avatar: head.avatar ? await thumbData(head.avatar, 96) : '', rev: head.rev || '', cats, products };
    return meta;
  } catch (e) { await log('LỖI lấy thông tin shop: ' + e.message); return null; }
  finally { for (const t of opened) { await dbgDetach(t); await chrome.tabs.remove(t).catch(() => {}); } }
}
async function shopMetaOne(it) {
  const prev = it.shopMeta || {};
  let best = { at: Date.now(), avatar: prev.avatar || '', rev: prev.rev || '', cats: prev.cats || [], products: prev.products || [] };
  const full = (m) => m.avatar && m.rev && (m.cats || []).length && (m.products || []).length >= 3 && m.products.every((p) => p.img);
  for (let a = 1; a <= 3 && !full(best); a++) {
    const m = await shopMetaTry(it);
    if (m) {
      if (m.avatar) best.avatar = m.avatar;
      if (m.rev) best.rev = m.rev;
      if ((m.cats || []).length) best.cats = m.cats;
      if ((m.products || []).length >= (best.products || []).length && m.products.some((p) => p.img || p.name)) best.products = m.products;
      else if ((m.products || []).length) best.products = best.products.map((p, i) => (!p.img && m.products[i] && m.products[i].img ? Object.assign({}, p, { img: m.products[i].img }) : p));
    }
    best.at = Date.now();
    if (!full(best) && a < 3) await log('Thông tin shop "' + (it.brand || it.title) + '" chưa đủ, thử lại lần ' + (a + 1) + '.');
  }
  await api('kalo_patch', { id: it.id, shopMeta: best });
  await log('Thông tin shop "' + (it.brand || it.title) + '": doanh thu ' + (best.rev || '?') + ', ' + (best.cats || []).length + ' ngành hàng, ' + (best.products || []).length + ' sản phẩm (' + (best.products || []).filter((p) => p.img).length + ' có ảnh)' + (best.avatar ? ', có logo' : ', thiếu logo') + '.');
}
async function metaAll(onlyId) {
  await log('Nhận lệnh lấy thông tin shop.');
  if (busy) { await log('Đang bận, bấm lại sau ít phút.'); return; }
  const c = await cfg();
  if (!c.pass || !c.enabled) { await log('Chưa nhập mật khẩu hoặc đang tắt tự quét.'); return; }
  busy = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    const r = await api('kalo_list', {});
    const all = (r.items || r.list || r || []);
    for (const it of all.filter((x) => x && x.kind === 'brandvideo' && x.shopId && !x.parent && (!onlyId || x.id === onlyId))) await shopMetaOne(it);
  } catch (e) { await log('LỖI: ' + e.message); }
  finally { clearInterval(ka); busy = false; }
}


// ---------- cập nhật thư mục: quét lại top 10 video, giữ phân tích video cũ, thêm video mới, đưa video rớt xuống "Đã rớt top" ----------
// Cập nhật thương hiệu: 2 thư mục sản phẩm chỉ cập nhật doanh số (doanh thu, lượt bán, đơn giá TB 30 ngày); video và phân tích giữ nguyên.
let prodMsg = [];
// Tìm đúng hàng sản phẩm theo tên trong bảng Sản phẩm của shop. So cả tên (không chỉ 30 chữ đầu):
// shop hay có nhiều sản phẩm cùng phần đầu tên ("[DEAL LIVE] Túi Xách Nữ HAPAS ..."). taken: các hàng đã dùng.
function findProduct(prods, name, taken) {
  const key = norm(name); if (!key) return -1;
  let best = -1, bs = 0;
  prods.forEach((c, i) => {
    if (taken && taken.has(i)) return;
    const t = norm(c[1] || '');
    // độ dài phần đầu tên dài nhất xuất hiện trong ô (tìm nhị phân vì càng dài càng khó khớp)
    let lo = 0, hi = key.length;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t.includes(key.slice(0, m))) lo = m; else hi = m - 1; }
    const sc = lo;
    if (sc > bs) { bs = sc; best = i; }
  });
  return bs >= Math.min(20, key.length) ? best : -1;
}
async function productStatsRefresh(it, kids, market, opened) {
  if (!kids.length) return;
  const end = new Date(Date.now() - 86400000), start = new Date(end.getTime() - 29 * 86400000);
  const url = 'https://www.kalodata.com/shop/detail?id=' + it.shopId + '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + encodeURIComponent(JSON.stringify([ymd(start), ymd(end)])) + '&cateValue=' + encodeURIComponent('[]');
  const t = await scanTab({ url, active: true }); opened.push(t.id);
  try { await chrome.windows.update(t.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
  await waitLoaded(t.id); await sleep(3000); await dbgAttach(t.id);
  await exec(t.id, pgDismissPopups).catch(() => 0);
  let ok = false;
  for (let i = 0; i < 6 && !ok; i++) { ok = await exec(t.id, pgClickTab, ['Sản phẩm']); if (!ok) await sleep(1500); }
  if (!ok) throw new Error('không thấy tab "Sản phẩm" của shop');
  if (!(await exec(t.id, pgWaitProductTable))) throw new Error('bảng sản phẩm không tải được');
  await sleep(1500);
  const prods = await exec(t.id, pgReadProducts);
  assertVND(prods.map((c) => c.find((x) => /^\s*(US)?\$|^₫/.test(x)) || ''));
  await dbgDetach(t.id); await chrome.tabs.remove(t.id).catch(() => {}); opened.splice(opened.indexOf(t.id), 1);
  const taken = new Set();
  for (const k of kids.slice().sort((a, b) => (a.productRank || 0) - (b.productRank || 0))) {
    const pi = findProduct(prods, k.productName, taken);
    const cells = pi >= 0 ? prods[pi] : null; if (pi >= 0) taken.add(pi);
    if (!cells) { await log('Sản phẩm ' + (k.productRank || '') + ': không còn trong bảng sản phẩm của shop, giữ số cũ.'); continue; }
    const ri = cells.findIndex((c) => /^₫/.test(c));
    if (ri < 0) { await log('Sản phẩm ' + (k.productRank || '') + ': không đọc được doanh thu, giữ số cũ.'); continue; }
    const st = { rev: cells[ri] || '', sold: cells[ri + 1] || '', aov: cells[ri + 2] || '' };
    await api('kalo_patch', { id: k.id, productStats: st });
    prodMsg.push('SP' + (k.productRank || '') + ' ' + ((k.productStats || {}).rev || '?') + ' → ' + st.rev);
    await log('Sản phẩm ' + (k.productRank || '') + ': doanh thu ' + ((k.productStats || {}).rev || '?') + ' → ' + st.rev + ', lượt bán ' + st.sold + ', đơn giá TB ' + st.aov + '.');
  }
}
async function refreshBrand(id) {
  await log('Nhận lệnh cập nhật top video: ' + id);
  if (busy) { await log('Đang bận với việc khác, bấm lại sau ít phút.'); return; }
  const c = await cfg();
  if (!c.pass || !c.enabled) { await log('Chưa nhập mật khẩu hoặc đang tắt tự quét.'); return; }
  busy = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  const opened = []; let newCount = -1, brandNm = ''; prodMsg = [];
  pipeCtx = { id, errors: [] }; // để trạng thái và lỗi của lần cập nhật hiện trên trang
  try {
    const all = (await api('kalo_list', {})).items || [];
    const it = all.find((x) => x.id === id && x.kind === 'brandvideo' && !x.parent);
    brandNm = it ? (it.brand || it.title || '') : '';
    if (!it) throw new Error('Không thấy thư mục thương hiệu ' + id);
    if (!it.shopId) throw new Error('Thư mục này chưa có mã shop, hãy quét lại bằng tên thương hiệu.');
    const market = (it.market || 'VN').toUpperCase(), N = Math.max(10, Math.min((it.rows || []).length || 10, 20));
    await setPipe('refresh', 'running', 'Đang quét lại top video của "' + it.brand + '"...');
    const end = new Date(Date.now() - 86400000), start = new Date(end.getTime() - 29 * 86400000);
    const period = '30 ngày (' + start.getDate() + '/' + (start.getMonth() + 1) + '–' + end.getDate() + '/' + (end.getMonth() + 1) + '/' + end.getFullYear() + ')';
    const url = 'https://www.kalodata.com/shop/detail?id=' + it.shopId + '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + encodeURIComponent(JSON.stringify([ymd(start), ymd(end)])) + '&cateValue=' + encodeURIComponent('[]');
    const tb = await scanTab({ url, active: true });
    try { await chrome.windows.update(tb.windowId, { focused: true }); } catch (_) { /* bỏ qua */ }
    const shopTab = tb.id; opened.push(shopTab);
    await waitLoaded(shopTab); await sleep(3000); await dbgAttach(shopTab);
    await exec(shopTab, pgDismissPopups).catch(() => 0);
    if (await exec(shopTab, pgLoggedOut).catch(() => false)) throw new Error('Kalodata đã hết phiên đăng nhập trên Chrome này. Đăng nhập lại rồi bấm cập nhật.');
    let ok = false;
    for (let i = 0; i < 6 && !ok; i++) { ok = await exec(shopTab, pgClickVideoTab); if (!ok) await sleep(1500); }
    if (!ok) throw new Error('Không thấy tab "Video & Quảng cáo" của shop.');
    if (!(await exec(shopTab, pgWaitVideoTable))) throw new Error('Bảng video trống hoặc không tải được.');
    let rows = await exec(shopTab, pgReadRows);
    const revs = rows.map((r) => parseNum(r[3]));
    if (!revs.every((v, i) => i === 0 || revs[i - 1] >= v)) { await exec(shopTab, pgSortRevenueDesc); await sleep(3000); await exec(shopTab, pgWaitVideoTable); rows = await exec(shopTab, pgReadRows); }
    assertVND(rows.map((r) => r[3]));
    rows = rows.slice(0, N);
    if (!rows.some((r) => parseNum(r[3]) > 0)) throw new Error('Tất cả video trong 30 ngày đều doanh thu ₫0, giữ nguyên dữ liệu cũ.');
    const vids = [], urls = []; const seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      let r = await exec(shopTab, pgOpenVideo, [i]);
      if (r && r.id && seen.has(r.id)) r = { id: '', why: 'trùng' };
      if (r && r.id) seen.add(r.id);
      vids.push(r && r.id || ''); urls.push(r && r.url || ''); await rememberMp4(r && r.id, r && r.url);
      for (let t = 0; t < 4; t++) { await pressKey(shopTab, 'Escape', 'Escape', 27); await sleep(700); if (!(await exec(shopTab, pgHasVideoModal))) break; }
    }
    await dbgDetach(shopTab); await chrome.tabs.remove(shopTab).catch(() => {}); opened.length = 0;
    if (vids.filter(Boolean).length < Math.ceil(rows.length / 2)) throw new Error('Chỉ lấy được mã ' + vids.filter(Boolean).length + '/' + rows.length + ' video, dừng để không làm hỏng dữ liệu cũ.');
    const dateRange = '[' + JSON.stringify([ymd(start), ymd(end)]).slice(1, -1) + ']';
    const out = rows.map((r, i) => {
      const cc = parseContent(r[1]);
      const lk = vids[i] ? '[Kalodata](https://www.kalodata.com/video/detail?id=' + vids[i] + '&language=vi-VN&currency=VND&region=' + market + '&dateRange=' + encodeURIComponent(dateRange) + ') · [TikTok](https://www.tiktok.com/@_/video/' + vids[i] + ')' : 'Chưa lấy được link (video có thể bị ẩn hoặc xóa)';
      return { rev: parseNum(r[3]), row: [String(i + 1), r[3], r[4], r[5], r[6], String(cc.sec), cc.caption, lk] };
    });
    const m = await api('kalo_refresh_merge', { id, vids, rows: out.map((x) => x.row), period });
    if (!m || !m.ok) throw new Error('Không gộp được dữ liệu: ' + JSON.stringify(m));
    newCount = m.added.length;
    await log('Cập nhật xong bảng: ' + m.added.length + ' video mới vào top (' + (m.reused || 0) + ' video đã có trong Kho ad, dùng lại phân tích), ' + m.dropped + ' video rớt top.');
    if (Array.isArray(m.pendingNew)) m.added = m.pendingNew; // chỉ lấy khung hình cho video thật sự mới
    if (m.added.length) {
      await ensureOffscreen(); await setRefererRule();
      const fresh = (await api('kalo_list', {})).items.find((x) => x.id === id) || {};
      const frames = (fresh.frames || vids.map(() => 0)).slice();
      const maxRev = Math.max(0, ...out.map((x) => x.rev));
      for (const i of m.added) {
        if (!urls[i] || (i >= 5 && maxRev > 0 && out[i].rev < maxRev * 0.05)) continue;
        try {
          const r = await chrome.runtime.sendMessage({ type: 'frames', url: urls[i] });
          if (r && r.frames && r.frames.length) { await api('kalo_frames_put', { id, index: i, frames: r.frames, duration: r.duration }); frames[i] = r.frames.length; await api('kalo_patch', { id, frames }); await log('Video mới ' + (i + 1) + ': ' + r.frames.length + ' khung hình'); }
          else await log('Video mới ' + (i + 1) + ': không tách được khung hình');
        } catch (e) { await log('Video mới ' + (i + 1) + ': lỗi khung hình ' + e.message); }
      }
      await api('kalo_patch', { id, frames, status: 'frames' });
    }
    try { await shopMetaOne({ id, shopId: it.shopId, market, brand: it.brand, shopMeta: it.shopMeta }); } catch (_) { /* bỏ qua */ }
    try { await productStatsRefresh(it, all.filter((x) => x.parent === id), market, opened); } catch (e) { await log('Không cập nhật được doanh số sản phẩm: ' + e.message); }
    await setPipe('refresh', 'done', 'Đã cập nhật: ' + m.added.length + ' video mới, ' + m.dropped + ' video rớt top.');
  } catch (e) {
    await log('LỖI cập nhật: ' + e.message);
    if (!LOGIN_ERR.test(e.message)) await tg('⚠️ <b>Cập nhật kênh lỗi</b>: ' + tgEsc(brandNm || id) + ': ' + tgEsc(e.message).slice(0, 300));
    else await tg('⚠️ <b>Kalodata đã hết phiên</b>, chưa cập nhật được kênh ' + tgEsc(brandNm || id) + '. Đăng nhập lại kalodata.com trên Chrome quét; lần hỏi sau (30 phút) tiện ích tự thử lại sau 1 ngày, hoặc bấm Cập nhật top 10.');
    await setPipe('refresh', 'error', 'Cập nhật lỗi: ' + e.message);
  } finally {
    for (const t of opened) { await dbgDetach(t); await chrome.tabs.remove(t).catch(() => {}); }
    clearInterval(ka); busy = false; pipeCtx = null;
  }
  // video mới: tạo mục Kho ad, gắn video, chép lời, nhắn Telegram (video cũ đã có thì bỏ qua)
  if (newCount > 0) await pipelineAndNotify(id);
  else if (newCount === 0) await tg('ℹ️ Đã cập nhật kênh <b>' + tgEsc(brandNm) + '</b>: top video không có video mới, chỉ cập nhật số liệu' + (prodMsg.length ? '. Sản phẩm: ' + prodMsg.join('; ') : '') + '.');
}


// ---------- chép lời video bằng Gemini (nghe âm thanh thật), lưu vào mục Kho ad ----------
const GEM = 'https://generativelanguage.googleapis.com';
const GEM_PROMPT = 'Bạn chép lời một video TikTok bán hàng bằng tiếng Việt. Nghe kỹ âm thanh và xem hình. Trả về JSON đúng dạng: {"transcript":[{"t":"mm:ss","who":"ai nói (mô tả ngắn)","text":"lời nói nguyên văn"}],"onscreen_text":[{"t":"mm:ss","text":"chữ hiện trên hình"}],"music_sfx":"nhạc nền và âm thanh","price_mentions":["mọi lần nhắc giá, nguyên văn"],"offer_mentions":["quà tặng, freeship, ưu đãi, số lượng có hạn..."],"cta":"lời kêu gọi mua và thời điểm","hook_first3s":"3 giây đầu: chữ, hình, lời","structure":[{"t":"mm:ss-mm:ss","what":"đoạn này làm gì"}],"comments_shown":["bình luận của khách hiện trên hình nếu có, nguyên văn"]}. Chỉ ghi điều nghe và thấy thật. Chỗ không nghe rõ ghi [không rõ]. Không suy diễn, không thêm.';
const VIS_PROMPT = 'Bạn mô tả hình ảnh một video TikTok bán hàng bằng tiếng Việt. Chỉ mô tả điều nhìn thấy, không đoán ý đồ bán hàng, không nhận xét, không chấm cảm xúc. Trả về JSON đúng dạng: {"visual":[{"time":"mm:ss-mm:ss","scene":"cảnh quay thấy gì (người, vật, hành động, bối cảnh)","camera":"góc máy, cỡ cảnh, chuyển động","text_on_screen":"chữ hiện trên hình, nguyên văn, rỗng nếu không có"}]}. Chia theo từng cảnh cắt thật, mốc thời gian đúng với video. Chỗ không thấy rõ ghi [không rõ].';
async function gemRun(key, models, fileUri, mime, prompt, validate) {
  let last = '';
  for (const m of models) {
    for (let a = 0; a < 2; a++) {
      let r; try { r = await fetch(GEM + '/v1beta/models/' + encodeURIComponent(m) + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ fileData: { mimeType: mime, fileUri } }, { text: prompt || GEM_PROMPT }] }], generationConfig: { temperature: 0.1, responseMimeType: 'application/json', maxOutputTokens: 16384 } }) }); } catch (e) { last = 'không kết nối được model ' + m + ' (' + e.message + ')'; await log(last + (a === 0 ? ', thử lại sau 5 giây.' : '')); if (a === 0) { await sleep(5000); continue; } break; }
      const j = await r.json().catch(() => ({}));
      if (r.ok) { const c = j.candidates && j.candidates[0]; const t = c && c.content && c.content.parts ? c.content.parts.map((p) => p.text || '').join('') : ''; if (t) { if (validate && !validate(t)) { last = 'model ' + m + ' trả về sai định dạng'; await log('Model ' + m + ' trả về sai định dạng, đổi model kế tiếp. [dài ' + t.length + ' ký tự] đầu: ' + t.slice(0, 140).replace(/\s+/g, ' ') + ' ... cuối: ' + t.slice(-90).replace(/\s+/g, ' ')); break; } return { model: m, text: t }; } last = 'trả lời rỗng'; break; }
      const msg = (j.error && j.error.message) || ''; last = r.status + ' ' + msg.slice(0, 120);
      if (r.status === 404) break;
      if (r.status === 429 || r.status === 503) { const mt = /retry in ([\d.]+)s/i.exec(msg); if (/PerDay|per day|limit: 0/i.test(msg)) { await log('Gemini hết hạn mức theo ngày (' + m + '), đổi model.'); break; } const w = Math.min(60, mt ? Math.ceil(parseFloat(mt[1])) + 2 : 10 * (a + 1)); await log('Gemini bận (' + r.status + ', ' + m + '), thử lại sau ' + w + ' giây.'); await sleep(w * 1000); continue; }
      break;
    }
  }
  throw new Error('Gemini: ' + last);
}
async function transcribeAll(prefix, idSet, internal, force) {
  await log('Nhận lệnh chép lời video.');
  if (busy && !internal) { await log('Đang bận, bấm lại sau.'); return; }
  const c = await cfg();
  if (!c.pass) { await log('Chưa nhập mật khẩu team.'); return; }
  busy = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    const pub = c.r2pub.replace(/\/+$/, '');
    // có danh sách mục cần chép lời thì chỉ tải các mục đó (kèm lời của bản cùng video), không tải cả Kho ad
    const init = idSet ? await api('ads_some', { ids: [...idSet], full: true, sib: true }) : await api('init', {});
    const key = init.key; if (!key) throw new Error('Máy chủ chưa có khóa Gemini (GEMINI_API_KEY trên Netlify).');
    // hết hạn mức ngày ở model này thì thử model sau; model không tồn tại (404) tự bỏ qua
    const models = ['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-flash-latest', 'gemini-flash-lite-latest'];
    const ads = (init.ads || init.lib || init.items || []).filter((x) => x && (idSet ? idSet.has(x.id) : /^ad_topgia/.test(x.id)) && (!prefix || x.id.indexOf(prefix) === 0));
    await log('Có ' + ads.length + ' ad để kiểm tra chép lời.');
    let done = 0, skip = 0, fail = 0; const retry = [];
    // Cùng một video xuất hiện ở thư mục thương hiệu và thư mục sản phẩm (cùng slug + 5 ký tự cuối mã): chỉ chép lời MỘT lần, các bản còn lại sao chép kết quả.
    const vkey = (id) => String(id).split('_')[1] + '_' + String(id).slice(-5);
    const sibAudio = {};
    (init.ads || init.lib || init.items || []).forEach((x) => { if (x && x.audio && x.audio.transcript && x.audio.transcript.length) sibAudio[vkey(x.id)] = x.audio; });
    for (const [kk, v] of Object.entries(init.sibAudio || {})) if (!sibAudio[kk]) sibAudio[kk] = v;
    for (const ad of ads.concat('__PASS2__')) {
      if (ad === '__PASS2__') { if (!retry.length) break; await log('Chạy lại ' + retry.length + ' video lỗi sau khi nghỉ 60 giây...'); await sleep(60000); fail = 0; ads.length = 0; retry.forEach((x) => ads.push(x)); retry.length = 0; for (const ad2 of ads.slice()) { await doOne(ad2); } continue; }
      await doOne(ad);
    }
    async function doOne(ad) {
      if (ad.audio && ad.audio.transcript && !force) { skip++; return; }
      if (!force && sibAudio[vkey(ad.id)]) {
        try { const fullS = await api('get', { id: ad.id }); fullS.audio = sibAudio[vkey(ad.id)]; await api('put', { entry: fullS }); done++; await log('Đã sao chép lời từ bản trùng: ' + ad.id + ' (không chép lại, tiết kiệm Gemini)'); return; } catch (e) { await log('Không sao chép được từ bản trùng ' + ad.id + ': ' + e.message + ', chép lại bằng Gemini.'); }
      }
      const url = pub + '/' + encodeURIComponent(ad.id) + '.mp4';
      const head = await fetch(url, { method: 'HEAD' }).catch(() => null);
      if (!head || !head.ok) { await log(ad.id + ': chưa có video trên R2, bỏ qua.'); skip++; return; }
      try {
        await log(ad.id + ': đang tải video từ R2...');
        const blob = await (await fetch(url)).blob();
        await log(ad.id + ': đang đưa lên Gemini (' + Math.round(blob.size / 1048576 * 10) / 10 + ' MB)...');
        const st = await fetch(GEM + '/upload/v1beta/files', { method: 'POST', headers: { 'x-goog-api-key': key, 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': String(blob.size), 'X-Goog-Upload-Header-Content-Type': 'video/mp4', 'Content-Type': 'application/json' }, body: JSON.stringify({ file: { display_name: ad.id } }) });
        const upUrl = st.headers.get('x-goog-upload-url'); if (!upUrl) throw new Error('không bắt đầu được tải lên Gemini (' + st.status + ')');
        const up = await fetch(upUrl, { method: 'POST', headers: { 'Content-Length': String(blob.size), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' }, body: blob });
        let file = (await up.json()).file; if (!file) throw new Error('tải lên Gemini thất bại');
        for (let i = 0; i < 40 && file.state !== 'ACTIVE'; i++) {
          if (file.state === 'FAILED') throw new Error('Gemini không xử lý được video');
          await sleep(3000); file = await (await fetch(GEM + '/v1beta/' + file.name, { headers: { 'x-goog-api-key': key } })).json();
        }
        await log(ad.id + ': Gemini đang nghe...');
        const res = await gemRun(key, models, file.uri, 'video/mp4', undefined, (t) => { try { const o = JSON.parse(String(t).replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()); return !!o && typeof o === 'object' && Array.isArray(o.transcript); } catch (_) { return false; } });
        let visual_draft = null;
        const parseVis = (txt) => { const t = String(txt).replace(/^```(?:json)?/i, '').replace(/```$/, '').trim(); const wrap = (o) => (Array.isArray(o) ? { visual: o } : o); try { return wrap(JSON.parse(t)); } catch (_) { const i = t.lastIndexOf('},'); if (i > 0) { try { return wrap(JSON.parse(t.slice(0, i + 1) + (t.startsWith('[') ? ']' : ']}'))); } catch (_2) { /* không cứu được */ } } return null; } };
        for (let tryV = 0; tryV < 2 && !visual_draft; tryV++) {
          try { await log(ad.id + ': Gemini đang xem hình (bảng Visual nháp)' + (tryV ? ' lần 2' : '') + '...'); const rv = await gemRun(key, [models[0], models[2], models[3], models[1]], file.uri, 'video/mp4', VIS_PROMPT, (t) => { const p = parseVis(t); return !!(p && Array.isArray(p.visual) && p.visual.length); }); const pv = parseVis(rv.text); if (pv && Array.isArray(pv.visual) && pv.visual.length) visual_draft = pv.visual; else await log(ad.id + ': Visual nháp trả về không đọc được' + (tryV ? '' : ', thử lại.')); } catch (e) { await log(ad.id + ': không lấy được Visual nháp (' + String(e.message).slice(0, 80) + ')' + (tryV ? ', Claude tự xem khung hình.' : ', thử lại.')); }
        }
        fetch(GEM + '/v1beta/' + file.name, { method: 'DELETE', headers: { 'x-goog-api-key': key } }).catch(() => {});
        let parsed; try { parsed = JSON.parse(res.text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()); } catch (_) { parsed = { raw: res.text.slice(0, 6000) }; }
        const full = await api('get', { id: ad.id });
        full.audio = Object.assign({}, parsed, { transcript: parsed.transcript || (parsed.raw ? [{ t: '', who: '', text: parsed.raw }] : []), model: res.model, at: Date.now() });
        if (visual_draft) full.audio.visual_draft = visual_draft;
        if (full.audio.transcript && full.audio.transcript.length) sibAudio[vkey(ad.id)] = full.audio;
        await api('put', { entry: full });
        done++; await log('Đã chép lời: ' + ad.id + ' (' + Math.round(blob.size / 1048576 * 10) / 10 + ' MB)');
      } catch (e) { fail++; retry.push(ad); await log('Lỗi chép lời ' + ad.id + ': ' + e.message); }
    }
    await log('Chép lời xong: ' + done + ' mới, ' + skip + ' bỏ qua, ' + fail + ' lỗi.');
  } catch (e) { await log('LỖI chép lời: ' + e.message); }
  finally { clearInterval(ka); if (!internal) busy = false; }
}

// ---------- quy trình tự động sau khi quét: tạo mục Kho ad, gắn video gốc, chép lời; lỗi báo lên web ----------
async function setPipe(step, state, msg) {
  if (!pipeCtx) return;
  try { await api('kalo_pipe', { id: pipeCtx.id, pipe: { step, state, msg, errors: pipeCtx.errors.slice(-12) } }); } catch (_) { /* thư mục chưa có hoặc mạng lỗi */ }
}
const adIdsOf = (it) => (it.rows || []).map((_, i) => { const m = /#ad=([A-Za-z0-9_]+)/.exec(JSON.stringify((it.details || [])[i] || '')); return m ? m[1] : ''; });
// mã video → mục Kho ad đã tạo trong lần chạy này (danh sách Kho ad đọc trễ ~1 phút nên phải nhớ tại chỗ):
// thương hiệu và sản phẩm thường có cùng video, chỉ tạo MỘT mục cho mỗi video.
const runVidAd = {};
async function ensureStubs(item) {
  const slug = norm(item.brand || item.title).slice(0, 12) || 'kalo';
  const tag = item.parent ? 'sp' + (item.productRank || 1) : 'b';
  const col = (n) => (item.columns || []).indexOf(n);
  let made = 0, skippedWeak = 0;
  // Lọc video yếu: doanh thu dưới 5% của video số 1 thì không tạo mục Kho ad (không tải, không chép lời, không phân tích). Luôn giữ tối thiểu top 5.
  const revOf = (r) => parseNum(String(r[col('Doanh thu')] || ''));
  const maxRev = Math.max(0, ...(item.rows || []).map(revOf));
  for (let i = 0; i < (item.rows || []).length; i++) {
    const det = (item.details || [])[i];
    if (det && /#ad=/.test(JSON.stringify(det))) continue;
    const vid = (item.vids || [])[i];
    if (!vid) continue;
    if (i >= 5 && maxRev > 0 && revOf(item.rows[i]) < maxRev * 0.05) {
      skippedWeak++;
      try { await api('kalo_detail_put', { id: item.id, index: i, detail: { title: 'Bỏ qua: doanh thu dưới 5% video số 1', skipped: true, depth: 'quick', awareness: '', cat: '', key_factor: '', layers: {}, links: [] } }); } catch (_) { /* bỏ qua */ }
      continue;
    }
    const row = item.rows[i];
    const caption = String(row[col('Caption')] || '').slice(0, 70);
    const base = item.parent ? String(item.productName || '').replace(/^\[[^\]]*\]\s*/, '').slice(0, 24) : String(item.brand || '').slice(0, 24);
    const title = base + ' #' + (i + 1) + (caption ? ' - ' + caption : '');
    // video trùng với video vừa tạo mục ở thư mục khác trong lần chạy này: trỏ về mục đó, không tạo mục mới
    if (runVidAd[vid]) {
      await api('kalo_detail_put', { id: item.id, index: i, detail: { title, depth: 'quick', pending: true, awareness: '', cat: '', key_factor: '', layers: {}, links: [{ label: 'Phân tích đầy đủ (Kho ad)', url: 'https://creativestr.netlify.app/#ad=' + runVidAd[vid] }] } });
      continue;
    }
    const id = 'ad_' + slug + '_' + tag + '_' + (i + 1) + '_' + String(vid).slice(-5);
    runVidAd[vid] = id;
    const lm = /\((https:[^)\s]+)\)/.exec(String(row[col('Link')] || ''));
    let thumbs = [];
    try { const f = await api('kalo_frames_get', { id: item.id, index: i }); thumbs = (f.frames || []).slice(0, 6); } catch (_) { /* không có khung hình */ }
    let exists = false; try { await api('get', { id }); exists = true; } catch (_) { /* chưa có */ }
    if (!exists) {
      await api('put', { entry: { id, vid: String(vid), title, source: lm ? lm[1] : '', date: String(row[col('Ngày đăng')] || ''), duration: Number(row[col('Giây')]) || 0, thumbs, kind: 'ref', transcript: '', transcript_goc: '', author: 'Kalodata (chờ Claude phân tích)',
        notes: 'Video top ' + (i + 1) + ' của ' + (item.parent ? 'sản phẩm ' + item.productRank : 'thương hiệu ' + (item.brand || '')) + ' (Kalodata, ước tính 30 ngày ' + (item.period || '') + '): doanh thu ' + row[col('Doanh thu')] + ', lượt xem ' + row[col('Lượt xem')] + ', lượt bán ' + row[col('Lượt bán')] + '.',
        analysis: { pending: true, summary: 'Chờ Claude phân tích', depth: 'quick', tags: {}, beats: [], hook: { text: '', type: '', concept: '', first3s: '' }, mechanism: { sentence: '', driver: '' }, strengths: [], weaknesses: [], lessons: [], variants: [], adaptations: [], emotion: [], visual: [], fit: { level: '', note: '' }, key_factor: '', awareness_reason: '' },
        savedAt: Date.now(), mechBy: 'pipeline' } });
    }
    await api('kalo_detail_put', { id: item.id, index: i, detail: { title, depth: 'quick', pending: true, awareness: '', cat: '', key_factor: '', layers: {}, links: [{ label: 'Phân tích đầy đủ (Kho ad)', url: 'https://creativestr.netlify.app/#ad=' + id }] } });
    made++;
  }
  if (skippedWeak) await log((item.brand || item.title) + ': bỏ ' + skippedWeak + ' video doanh thu dưới 5% video số 1 (không tải, không chép lời).');
  return made;
}
// Nhắn Telegram khi chép lời xong. Quét theo từ khóa: gom đủ các thương hiệu rồi nhắn một lần. Quét lẻ: nhắn ngay.
const noMp4 = new Set(); // mã mục Kho ad của video không lấy được mp4: không phân tích, xóa khỏi Kho ad
// Tự chép lời lại cho thương hiệu còn video thiếu lời: mỗi lần hỏi (30 phút) xem có thương hiệu nào đã chờ đủ 3 giờ.
// Đủ lời (hoặc đã thử 8 lần) thì nhắn Telegram dòng lệnh cho Claude như bình thường.
async function retryTranscripts() {
  if (busy) return;
  const c = await cfg(); if (!c.pass || !c.enabled) return;
  const st = (await chrome.storage.local.get({ trRetry: {} })).trRetry || {}, now = Date.now();
  const id = Object.keys(st).find((k) => now - (st[k].last || 0) >= 3 * 3600000);
  if (!id) return;
  const r = st[id]; r.tries = (r.tries || 0) + 1; r.last = now; await chrome.storage.local.set({ trRetry: st });
  let all; try { all = (await api('kalo_list', {})).items || []; } catch (_) { return; }
  const items = all.filter((x) => x.id === id || x.parent === id);
  const ids = new Set(); items.forEach((it) => adIdsOf(it).forEach((x, i) => { const d = (it.details || [])[i]; if (x && (!d || d.pending)) ids.add(x); }));
  const done = async (got) => { const s2 = (await chrome.storage.local.get({ trRetry: {} })).trRetry || {}; delete s2[id]; await chrome.storage.local.set({ trRetry: s2 }); await notifyDone('', r.nm, { id, got, total: ids.size, final: true }); };
  if (!items.length || !ids.size) { const s2 = (await chrome.storage.local.get({ trRetry: {} })).trRetry || {}; delete s2[id]; await chrome.storage.local.set({ trRetry: s2 }); return; }
  await log('Tự chép lời lại (lần ' + r.tries + '/8) cho "' + r.nm + '".');
  await transcribeAll('', ids, false, false);
  let got = 0; try { got = ((await api('ads_some', { ids: [...ids] })).ads || []).filter((x) => x.hasTranscript).length; } catch (_) { return; }
  if (got < ids.size && r.tries >= 8) await tg('⚠️ <b>' + tgEsc(r.nm) + '</b>: sau 8 lần (khoảng 1 ngày) vẫn chỉ chép được lời ' + got + '/' + ids.size + ' video. Thường do video chưa gắn được (thiếu mp4) hoặc Gemini hết hạn mức kéo dài. Bấm "Chạy lại" ở thư mục này trên trang Quét.');
  if (got >= ids.size || r.tries >= 8) await done(got);
  else await log('"' + r.nm + '": đã có lời ' + got + '/' + ids.size + ' video, khoảng 3 giờ nữa thử lại.');
}
async function notifyDone(kw, nm, res) {
  const esc = (s) => String(s || '').replace(/[<>&]/g, ' ').trim();
  const got = res ? res.got : 0, tot = res ? res.total : 0;
  let list = null;
  if (kw) {
    const st = (await chrome.storage.local.get({ kwBatch: null })).kwBatch;
    const b = st && st.kw === kw ? st : { kw, total: 1, done: [] };
    b.done.push({ id: res && res.id, nm, got, tot });
    if (b.done.length < b.total) { await chrome.storage.local.set({ kwBatch: b }); await log('Từ khóa "' + kw + '": xong ' + b.done.length + '/' + b.total + ' thương hiệu, chờ các thương hiệu còn lại rồi mới nhắn Telegram.'); return; }
    await chrome.storage.local.set({ kwBatch: null });
    list = b.done;
  } else list = [{ id: res && res.id, nm, got, tot }];
  // còn video chưa chép được lời (thường do Gemini hết hạn mức): tự chép lại sau, đủ lời mới nhắn lệnh cho Claude
  const short = res && res.final ? [] : list.filter((x) => x.id && x.tot > 0 && x.got < x.tot);
  if (short.length) {
    const st = (await chrome.storage.local.get({ trRetry: {} })).trRetry || {};
    for (const x of short) st[x.id] = { nm: x.nm, tries: 0, last: Date.now() };
    await chrome.storage.local.set({ trRetry: st });
    await tg('⏳ ' + short.map((x) => '<b>' + esc(x.nm) + '</b>: đã chép lời ' + x.got + '/' + x.tot + ' video').join('\n') + '\nPhần còn lại chưa chép được (Gemini hết hạn mức). Tiện ích sẽ tự chép lại khoảng mỗi 3 giờ; đủ lời sẽ nhắn dòng lệnh cho Claude.');
    await log('Còn video thiếu lời, hẹn tự chép lại: ' + short.map((x) => x.nm).join(', '));
    list = list.filter((x) => !short.includes(x));
    if (!list.length) return;
  }
  const ok = list.filter((x) => x.got > 0);
  const lines = list.map((x) => '• ' + esc(x.nm) + ': ' + (x.tot === 0 ? 'không có video mới cần phân tích (video trong top đều đã phân tích, chỉ cập nhật số liệu)' : x.got > 0 ? 'chép lời ' + x.got + '/' + x.tot + ' video mới' : 'chưa chép được lời (xem lỗi trên web)')).join('\n');
  if (!ok.length) {
    if (list.some((x) => x.tot === 0)) { await api('playbook_notify', { text: 'ℹ️ Đã cập nhật top video:\n' + lines }); await log('Đã nhắn Telegram: không có video mới cần phân tích.'); }
    else await log('Không có thương hiệu nào chép được lời, không nhắn Telegram.');
    return;
  }
  const names = ok.map((x) => esc(x.nm)).join(', ');
  const cmd = 'phân tích thư mục ' + names + (kw ? ' (từ khóa ' + esc(kw) + ')' : '');
  const head = kw ? '✅ Từ khóa <b>' + esc(kw) + '</b> đã chép lời xong:' : '✅ Đã chép lời xong:';
  await api('playbook_notify', { text: head + '\n' + lines + '\n\nChạm vào dòng dưới để sao chép, rồi dán cho Claude trong app:\n<code>' + cmd + '</code>' });
  await log('Đã nhắn Telegram: chờ Claude phân tích ' + names);
}

async function pipeline(brandId) {
  await log('Quy trình tự động bắt đầu: ' + brandId);
  if (busy) { await log('Đang bận với việc khác, bấm "Chạy lại" sau ít phút.'); return; }
  pipeCtx = { id: brandId, errors: [] }; // mỗi lần chạy bắt đầu với danh sách lỗi sạch (lỗi cũ không tồn tại mãi)
  const c = await cfg();
  if (!c.pass) { await log('Chưa nhập mật khẩu team.'); pipeCtx = null; return; }
  busy = true;
  const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    const getItems = async () => { const all = (await api('kalo_list', {})).items || []; return all.filter((x) => x.id === brandId || x.parent === brandId).sort((a, b) => (a.parent ? a.productRank || 9 : 0) - (b.parent ? b.productRank || 9 : 0)); };
    let items = await getItems();
    if (!items.some((x) => x.id === brandId)) { await log('Không thấy thư mục thương hiệu ' + brandId + ' (bước quét chưa thành công).'); return; }
    if (items.length < 3) pipeCtx.errors.push('Chỉ có ' + items.length + '/3 thư mục (thương hiệu và 2 sản phẩm). Bước quét sản phẩm chưa xong hoặc bị lỗi, xem nhật ký tiện ích.');
    await setPipe('stubs', 'running', 'Tạo mục trong Kho ad cho từng video...');
    for (const k in runVidAd) delete runVidAd[k];
    // video đã có trong Kho ad (cùng mã video gốc) thì dùng lại mục cũ và phần phân tích cũ, không tạo mục trùng
    for (const it of items) { try { const r = await api('kalo_link_existing', { id: it.id }); if (r.linked) await log((it.brand || it.title) + (it.parent ? ' (sản phẩm ' + it.productRank + ')' : '') + ': ' + r.linked + ' video đã có trong Kho ad, dùng lại, không phân tích lại.'); } catch (e) { await log('Không dò được video trùng (' + e.message + '), vẫn chạy tiếp.'); } }
    items = await getItems();
    for (const it of items) { try { await ensureStubs(it); } catch (e) { await log('LỖI tạo mục Kho ad (' + it.id.slice(-6) + '): ' + e.message); } }
    items = await getItems();
    await setPipe('attach', 'running', 'Gắn video gốc vào Kho ad (lấy mp4 từ Kalodata, đưa lên R2)...');
    if (!c.r2key || !c.r2secret) pipeCtx.errors.push('Chưa nhập khóa Cloudflare R2 trong cửa sổ tiện ích, nên không gắn được video và không chép lời được.');
    else for (const it of items) { try { await attachAll(it.id, true); } catch (e) { await log('LỖI gắn video: ' + e.message); } }
    if (noMp4.size) {
      // chỉ gỡ mục nháp chưa phân tích; mục đã có phần Claude hoặc đang là bản gốc của bản trùng thì giữ nguyên
      for (const id of [...noMp4]) {
        let e = null; try { e = await api('get', { id }); } catch (_) { e = null; }
        if (!e || e.mechBy === 'Claude' || (e.dupIds || []).length) { noMp4.delete(id); await log('Giữ lại ' + id + (e ? ' (đã có phân tích hoặc có bản trùng)' : ' (không đọc được mục, không xoá cho an toàn)') + ' dù chưa lấy được mp4.'); }
      }
    }
    if (noMp4.size) {
      try {
        items = await getItems();
        for (const it of items) { let ch = false; (it.details || []).forEach((dd, i) => { const m = ((dd && dd.links && dd.links[0] && dd.links[0].url) || '').match(/#ad=(.+)$/); if (m && noMp4.has(m[1])) { it.details[i] = null; ch = true; } }); if (ch) await api('kalo_put', { item: it }); }
        for (const id of noMp4) { try { await api('del', { id }); } catch (_) { /* bỏ qua */ } }
        await log('Đã gỡ ' + noMp4.size + ' mục video chưa có mp4 khỏi Kho ad.');
      } catch (e) { await log('Lỗi bỏ video không có mp4: ' + e.message); }
      noMp4.clear(); items = await getItems();
    }
    // chỉ video CHƯA có phần Claude mới cần chép lời và phân tích (video cũ đã phân tích thì bỏ qua)
    const ids = new Set(); items.forEach((it) => adIdsOf(it).forEach((x, i) => { const d = (it.details || [])[i]; if (x && (!d || d.pending)) ids.add(x); }));
    await setPipe('transcribe', 'running', 'Chép lời ' + ids.size + ' video bằng Gemini...');
    // Kho ad đọc danh sách trễ tới ~1 phút: chờ các mục mới hiện ra
    for (let i = 0; i < 12; i++) { const init = await api('ads_some', { ids: [...ids] }); const have = new Set((init.ads || []).map((x) => x.id)); if ([...ids].every((x) => have.has(x))) break; await sleep(10000); }
    await transcribeAll('', ids, true);
    const init2 = await api('ads_some', { ids: [...ids] });
    const got = (init2.ads || []).filter((x) => ids.has(x.id) && x.hasTranscript).length;
    if (got < ids.size) pipeCtx.errors.unshift('Mới chép lời được ' + got + '/' + ids.size + ' video. Phần còn lại thường do hết hạn mức Gemini trong ngày hoặc video chưa có trên R2: bấm "Chạy lại" sau (hạn mức làm mới mỗi ngày).');
    await setPipe('claude', got < ids.size ? 'warn' : 'waiting', 'Đã quét, gắn video và chép lời ' + got + '/' + ids.size + ' video. Bước tiếp theo: nhắn Claude "phân tích thư mục này" để phân tích từng video và viết chiến lược.');
    await log('Quy trình tự động xong: chép lời ' + got + '/' + ids.size);
    // Không gọi Claude API: ghi kết quả để tick() nhắn Telegram (gom theo từ khóa), bạn chạm sao chép rồi dán cho Claude trong app.
    try {
      const bi = items.find((x) => x.id === brandId) || {};
      lastPipeResult = { id: brandId, nm: String(bi.brand || bi.title || brandId), got, total: ids.size };
      if (pipeCtx && pipeCtx.id === brandId) pipeCtx.result = lastPipeResult;
    } catch (_) { /* bỏ qua */ }
  } catch (e) {
    pipeCtx && pipeCtx.errors.push('LỖI quy trình: ' + e.message);
    await setPipe('error', 'error', 'Quy trình dừng giữa chừng: ' + e.message);
    await log('LỖI quy trình: ' + e.message);
  } finally { clearInterval(ka); busy = false; pipeCtx = null; }
}

// ---------- thử từng model Gemini trên 2 video, lưu kết quả để so sánh ----------
const VT_PROMPT = 'Xem video quảng cáo này và trả về JSON (tiếng Việt, không bịa, thấy gì ghi nấy): {"visual":[{"time":"mm:ss-mm:ss","scene":"cảnh quay thấy gì","camera":"góc quay","text_on_screen":"chữ trên hình nếu có","purpose":"mục đích của cảnh"}],"emotion":[{"time":"mm:ss","level":1-10,"label":"người xem cảm thấy gì"}],"beats":[{"beat":"Hook|Problem|Promise|Mechanism|Objection|Proof|Offer|Risk reversal|CTA","present":true/false,"time":"mm:ss","quote":"trích đúng câu hoặc mô tả cảnh"}],"audio_type":"lời nói hay chỉ nhạc/lời bài hát"}. Có đúng 9 beat theo thứ tự trên. Nếu âm thanh là bài hát thì ghi audio_type là "bài hát" và không coi lời bài hát là lời bán hàng.';
async function visualTest() {
  await log('Thử Gemini xuất Visual/emotion/beat cho 2 video.');
  if (busy) { await log('Đang bận, bấm lại sau.'); return; }
  const c = await cfg(); if (!c.pass) { await log('Chưa nhập mật khẩu team.'); return; }
  busy = true; const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    const pub = c.r2pub.replace(/\/+$/, '');
    const init = await api('init', {}); const key = init.key; if (!key) throw new Error('Chưa có khóa Gemini.');
    const ids = ['ad_enchen_sp1_2_76725', 'ad_underthinker_b_2_44754'];
    const m = 'gemini-3-flash-preview'; const out = [];
    for (const id of ids) {
      const t0 = Date.now();
      const blob = await (await fetch(pub + '/' + id + '.mp4')).blob();
      const st = await fetch(GEM + '/upload/v1beta/files', { method: 'POST', headers: { 'x-goog-api-key': key, 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': String(blob.size), 'X-Goog-Upload-Header-Content-Type': 'video/mp4', 'Content-Type': 'application/json' }, body: JSON.stringify({ file: { display_name: id } }) });
      const upUrl = st.headers.get('x-goog-upload-url'); if (!upUrl) throw new Error('không bắt đầu được tải lên');
      const up = await fetch(upUrl, { method: 'POST', headers: { 'Content-Length': String(blob.size), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' }, body: blob });
      let file = (await up.json()).file;
      for (let i = 0; i < 40 && file.state !== 'ACTIVE'; i++) { await sleep(3000); file = await (await fetch(GEM + '/v1beta/' + file.name, { headers: { 'x-goog-api-key': key } })).json(); }
      const r = await fetch(GEM + '/v1beta/models/' + encodeURIComponent(m) + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ fileData: { mimeType: 'video/mp4', fileUri: file.uri } }, { text: VT_PROMPT }] }], generationConfig: { temperature: 0.1, responseMimeType: 'application/json' } }) });
      const j = await r.json().catch(() => ({})); const rec = { id, ok: r.ok, ms: Date.now() - t0, usage: j.usageMetadata || null };
      const t = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts || []).map((p) => p.text || '').join('');
      try { rec.j = JSON.parse(t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()); } catch (_) { rec.raw = t.slice(0, 3000); rec.err = r.ok ? 'JSON hỏng' : (r.status + ' ' + ((j.error && j.error.message) || '').slice(0, 120)); }
      out.push(rec);
      fetch(GEM + '/v1beta/' + file.name, { method: 'DELETE', headers: { 'x-goog-api-key': key } }).catch(() => {});
      await log('Thử visual ' + id.slice(-8) + ': ' + (rec.j ? 'được (' + Math.round(rec.ms / 1000) + 's)' : rec.err));
    }
    await api('kalo_put', { item: { id: 'kalo_vtest', kind: 'bench', title: 'Thử Gemini Visual', notes: 'Kết quả thử, sẽ xóa sau khi so sánh.', details: out, rows: [] } });
    await log('Thử visual xong, đã lưu kết quả. Báo lại cho Claude.');
  } catch (e) { await log('LỖI thử visual: ' + e.message); }
  finally { clearInterval(ka); busy = false; }
}
async function benchModels() {
  await log('Nhận lệnh thử model Gemini.');
  if (busy) { await log('Đang bận, bấm lại sau.'); return; }
  const c = await cfg(); if (!c.pass) { await log('Chưa nhập mật khẩu team.'); return; }
  busy = true; const ka = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    const pub = c.r2pub.replace(/\/+$/, '');
    const init = await api('init', {}); const key = init.key; if (!key) throw new Error('Chưa có khóa Gemini.');
    const ids = ['ad_topgia_sp2_7_s8iv6', 'ad_topgia_7_mwdcbvfd'];
    const models = ['gemini-flash-latest', 'gemini-3-flash-preview', 'gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];
    const out = [];
    for (const id of ids) {
      const blob = await (await fetch(pub + '/' + id + '.mp4')).blob();
      await log('Thử model: tải ' + id + ' (' + Math.round(blob.size / 1048576 * 10) / 10 + ' MB) lên Gemini...');
      const st = await fetch(GEM + '/upload/v1beta/files', { method: 'POST', headers: { 'x-goog-api-key': key, 'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start', 'X-Goog-Upload-Header-Content-Length': String(blob.size), 'X-Goog-Upload-Header-Content-Type': 'video/mp4', 'Content-Type': 'application/json' }, body: JSON.stringify({ file: { display_name: id } }) });
      const upUrl = st.headers.get('x-goog-upload-url'); if (!upUrl) throw new Error('không bắt đầu được tải lên');
      const up = await fetch(upUrl, { method: 'POST', headers: { 'Content-Length': String(blob.size), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' }, body: blob });
      let file = (await up.json()).file;
      for (let i = 0; i < 40 && file.state !== 'ACTIVE'; i++) { await sleep(3000); file = await (await fetch(GEM + '/v1beta/' + file.name, { headers: { 'x-goog-api-key': key } })).json(); }
      for (const m of models) {
        const t0 = Date.now(); let rec = { id, model: m, ok: false, err: '' };
        for (let a = 0; a < 3; a++) {
          try {
            const r = await fetch(GEM + '/v1beta/models/' + encodeURIComponent(m) + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ contents: [{ role: 'user', parts: [{ fileData: { mimeType: 'video/mp4', fileUri: file.uri } }, { text: GEM_PROMPT }] }], generationConfig: { temperature: 0.1, responseMimeType: 'application/json' } }) });
            const j = await r.json().catch(() => ({}));
            if (r.ok) { const t = (j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts || []).map((p) => p.text || '').join(''); try { rec.j = JSON.parse(t.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim()); rec.ok = true; } catch (_) { rec.err = 'JSON hỏng'; rec.raw = t.slice(0, 800); } break; }
            rec.err = r.status + ' ' + ((j.error && j.error.message) || '').slice(0, 80);
            if (r.status === 503 || r.status === 429) { if (/PerDay|per day|limit: 0|exceeded your current quota/i.test(rec.err)) break; await sleep(8000); continue; } break;
          } catch (e) { rec.err = 'FETCH ' + e.message; await sleep(4000); }
        }
        rec.ms = Date.now() - t0; out.push(rec);
        await log('Thử ' + m + ' / ' + id.slice(-8) + ': ' + (rec.ok ? 'được (' + Math.round(rec.ms / 1000) + 's)' : rec.err));
      }
      fetch(GEM + '/v1beta/' + file.name, { method: 'DELETE', headers: { 'x-goog-api-key': key } }).catch(() => {});
    }
    await api('kalo_put', { item: { id: 'kalo_bench', kind: 'bench', title: 'Thử model Gemini', notes: 'Kết quả thử model, sẽ xóa sau khi so sánh.', details: out, rows: [] } });
    await log('Thử model xong, đã lưu kết quả. Báo lại cho Claude.');
  } catch (e) { await log('LỖI thử model: ' + e.message); }
  finally { clearInterval(ka); busy = false; }
}

// ---------- Video từ Meta Ads Library (máy chạy nền tìm, tiện ích đưa lên R2 để Kho ad phát được) ----------
async function fbVideosAll() {
  const c = await cfg();
  if (!c.pass || !c.r2key || !c.r2secret) return;
  let items = [];
  try { items = (await api('scan_vlist', {})).items || []; } catch (e) { return; }
  if (!items.length) return;
  const r2 = { account: c.r2account.trim(), bucket: c.r2bucket.trim(), key: c.r2key.trim(), secret: c.r2secret.trim() };
  await ensureOffscreen();
  let ok = 0;
  for (const it of items.slice(0, 10)) {
    const res = await chrome.runtime.sendMessage({ type: 'upload', url: it.url, adId: it.id, r2 }).catch((e) => ({ error: String(e && e.message || e) }));
    if (res && res.ok) { ok++; await api('scan_vdone', { id: it.id }).catch(() => {}); }
    else { await api('scan_vdone', { id: it.id, error: (res && res.error) || 'không tải được' }).catch(() => {}); await log('Video Meta ' + it.id + ': chưa đưa lên R2 được (' + ((res && res.error) || 'lỗi') + ').'); }
  }
  if (ok) await log('Đã đưa ' + ok + ' video Meta Ads Library lên R2 cho Kho ad.');
}
// ---------- offscreen: tải mp4 và cắt khung hình ----------
async function ensureOffscreen() {
  const has = await chrome.offscreen.hasDocument().catch(() => false);
  if (!has) await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['BLOBS'], justification: 'Tải video và cắt khung hình để phân tích' });
}
async function setRefererRule() {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [9001], addRules: [{ id: 9001, priority: 1, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'Referer', operation: 'set', value: 'https://www.kalodata.com/' }] }, condition: { urlFilter: 'kalocdn.com', resourceTypes: ['xmlhttprequest', 'media', 'other'] } }] });
  } catch (e) { await log('Không đặt được Referer: ' + e.message); }
}
