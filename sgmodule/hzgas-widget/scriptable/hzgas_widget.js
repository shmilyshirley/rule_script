// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: blue; icon-glyph: fire;
// ====== 代码开始 (杭州燃气小组件 v3.1.0 Surge 联动版) ======

const APP_VERSION = "3.1.0";
const ENDPOINT = "https://ht-service.hzgas.cn/card_no/OnlineService/transferSystem/queryMeterDate";
const SURGE_SYNC_URL = "https://ht-service.hzgas.cn/__hzgas_surge_sync";
const WX_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.78(0x18004e33) NetType/WIFI Language/zh_CN";
const SETTINGS_KEY = "HZGasWidget_SettingsV3_" + Script.name();
const CACHE_PREFIX = "HZGasWidget_CacheV3_" + Script.name() + "_";

const DEFAULT_SETTINGS = {
  userNo: "",
  meterNo: "",
  cookie: "",
  surgeAutoSync: false,
  title: "每日用气",
  refreshHours: 3,
  themeMode: "auto",
  accentColor: "#2F80ED",
  peakColor: "#FF9500",
  lightBgStart: "#FFFFFF",
  lightBgEnd: "#F3F7FD",
  darkBgStart: "#1C1C1E",
  darkBgEnd: "#12151C",
  fontScale: 100,
  showCost: false,
  unitPrice: 3.1
};

// 1. 本地存储与解析工具
function loadSettings() {
  try {
    if (Keychain.contains(SETTINGS_KEY)) {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(Keychain.get(SETTINGS_KEY)) };
    }
  } catch (e) {}
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(s) {
  const merged = { ...DEFAULT_SETTINGS, ...s };
  Keychain.set(SETTINGS_KEY, JSON.stringify(merged));
  return merged;
}

function cacheKey(meterNo, days) { return `${CACHE_PREFIX}${meterNo}_${days}`; }

function loadCache(meterNo, days) {
  try {
    const k = cacheKey(meterNo, days);
    if (Keychain.contains(k)) return JSON.parse(Keychain.get(k));
  } catch (e) {}
  return null;
}

function saveCache(meterNo, days, records) {
  try { Keychain.set(cacheKey(meterNo, days), JSON.stringify({ updatedAt: Date.now(), records })); } catch (e) {}
}

function clearMeterCache(meterNo) {
  if (!meterNo) return;
  [7, 30].forEach((d) => {
    const k = cacheKey(meterNo, d);
    try { if (Keychain.contains(k)) Keychain.remove(k); } catch (e) {}
  });
}

function cleanCookieVal(input) {
  const s = String(input || "").trim();
  if (!s) return "";
  const m = s.match(/logged_in_user=([^;\s'"\\]+)/i);
  return m ? m[1] : s.replace(/^Cookie:\s*/i, "").split(";")[0].trim();
}

function parsePacketText(raw) {
  const t = String(raw || "");
  return {
    userNo: (t.match(/(?:userNo|user_number)=([A-Za-z0-9]+)/i) || [])[1] || "",
    meterNo: (t.match(/meterNo=([A-Za-z0-9]+)/i) || [])[1] || "",
    cookie: (t.match(/logged_in_user=([^;\s'"\\]+)/i) || [])[1] || ""
  };
}

function maskId(val) {
  const s = String(val || "").trim();
  return !s ? "未配置" : s.length <= 8 ? s : s.slice(0, 4) + "****" + s.slice(-4);
}

function isConfigured(s) {
  return Boolean(String(s.userNo || "").trim() && String(s.meterNo || "").trim() && String(s.cookie || "").trim());
}

// 2. 从 Surge 本机桥接接口拉取最新凭证
async function syncFromSurge(currentSettings) {
  const req = new Request(SURGE_SYNC_URL);
  req.timeoutInterval = 3;
  req.headers = { "X-HZGas-Bridge": "scriptable", "Accept": "application/json" };

  try {
    const raw = await req.loadString();
    const code = req.response ? req.response.statusCode : 0;
    if (code !== 200 || !raw) {
      return { ok: false, changed: false, message: `未检测到 Surge 模块 (HTTP ${code})`, settings: currentSettings };
    }
    const json = JSON.parse(raw);
    if (!json.ok || !json.data || !json.data.cookie) {
      return { ok: false, changed: false, message: json.message || "Surge 中暂无已捕获的凭证", settings: currentSettings };
    }
    const d = json.data;
    const userNo = String(d.userNo || "").trim();
    const meterNo = String(d.meterNo || "").trim();
    const cookie = cleanCookieVal(d.cookie);
    if (!userNo || !meterNo || !cookie) {
      return { ok: false, changed: false, message: "Surge 返回的凭证不完整", settings: currentSettings };
    }

    const changed =
      currentSettings.userNo !== userNo ||
      currentSettings.meterNo !== meterNo ||
      currentSettings.cookie !== cookie ||
      !currentSettings.surgeAutoSync;

    if (currentSettings.meterNo && currentSettings.meterNo !== meterNo) {
      clearMeterCache(currentSettings.meterNo);
    }
    const next = changed
      ? saveSettings({ ...currentSettings, userNo, meterNo, cookie, surgeAutoSync: true })
      : currentSettings;

    return { ok: true, changed, updatedAt: d.updatedAt || 0, message: "同步成功", settings: next };
  } catch (e) {
    return { ok: false, changed: false, message: "连接 Surge 失败: " + e.message, settings: currentSettings };
  }
}

// 3. 杭州燃气接口请求
function formatDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function fetchGasData(creds, days, allowCache = true) {
  const userNo = String(creds.userNo || "").trim();
  const meterNo = String(creds.meterNo || "").trim();
  const cookieVal = cleanCookieVal(creds.cookie);
  if (!userNo || !meterNo || !cookieVal) return { needBind: true, authExpired: false, error: null, records: [] };

  const today = new Date();
  const start = new Date(today.getTime() - days * 86400 * 1000);
  const url = `${ENDPOINT}?userNo=${encodeURIComponent(userNo)}&meterNo=${encodeURIComponent(meterNo)}&startTime=${formatDate(start)}&endTime=${formatDate(today)}&limit=${days + 5}`;

  const req = new Request(url);
  req.timeoutInterval = 15;
  req.headers = {
    "Cookie": `logged_in_user=${cookieVal}`,
    "User-Agent": WX_UA,
    "Accept": "application/json, text/plain, */*",
    "Referer": `https://ht-service.hzgas.cn/web/ui/daily_usage?user_number=${encodeURIComponent(userNo)}`,
    "Accept-Language": "zh-CN,zh-Hans;q=0.9",
    "X-From-Widget": "1"
  };

  try {
    const raw = await req.loadString();
    const code = req.response ? req.response.statusCode : 0;
    if (code === 401 || code === 403) {
      return { needBind: false, authExpired: true, error: `登录凭证已失效 (HTTP ${code})，请打开微信「每日用气」刷新`, records: [] };
    }
    if (code < 200 || code >= 300 || !raw.trim()) throw new Error(`HTTP ${code}`);

    const json = JSON.parse(raw);
    if (String(json.status) !== "200" || !Array.isArray(json.data)) {
      const msg = json.message || json.error || "接口返回异常";
      if (/鉴权|登录|授权|403|401/.test(String(msg))) {
        return { needBind: false, authExpired: true, error: `鉴权失败 (${msg})，请打开微信「每日用气」刷新`, records: [] };
      }
      throw new Error(msg);
    }

    const records = json.data
      .map((it) => ({
        date: String(it.useTime || "").slice(0, 10),
        usage: Number.isFinite(Number(it.usage)) ? Number(it.usage) : 0,
        reading: Number.isFinite(Number(it.reading)) ? Number(it.reading) : 0
      }))
      .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.date))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (!records.length) throw new Error("该表具近期无用气记录");
    saveCache(meterNo, days, records);
    return { needBind: false, authExpired: false, error: null, records };
  } catch (e) {
    if (allowCache) {
      const cached = loadCache(meterNo, days);
      if (cached && cached.records && cached.records.length) {
        return { needBind: false, authExpired: false, error: null, records: cached.records };
      }
    }
    return { needBind: false, authExpired: false, error: "数据获取失败: " + e.message, records: [] };
  }
}

// 4. 主题与排版辅助
function pickColor(lightHex, darkHex, mode, alpha = 1) {
  const l = new Color(lightHex, alpha), d = new Color(darkHex, alpha);
  return mode === "light" ? l : mode === "dark" ? d : Color.dynamic(l, d);
}

function getTheme(s) {
  const mode = s.themeMode || "auto";
  const g = new LinearGradient();
  g.colors = [
    pickColor(s.lightBgStart || "#FFFFFF", s.darkBgStart || "#1C1C1E", mode),
    pickColor(s.lightBgEnd || "#F3F7FD", s.darkBgEnd || "#12151C", mode)
  ];
  g.locations = [0, 1];
  return {
    gradient: g,
    cardBg: pickColor("#EDF2F9", "#2C2C2E", mode, 0.85),
    divider: pickColor("#E5E5EA", "#3A3A3C", mode),
    primary: pickColor("#111111", "#FFFFFF", mode),
    secondary: pickColor("#6E6E73", "#AEAEB2", mode),
    accent: new Color(s.accentColor || "#2F80ED"),
    peak: new Color(s.peakColor || "#FF9500"),
    warn: new Color("#FF9500"),
    scale: Math.max(0.8, Math.min(1.15, (Number(s.fontScale) || 100) / 100))
  };
}

function addLine(c, text, font, color, minScale = 0.65) {
  const t = c.addText(String(text));
  t.font = font; t.textColor = color; t.lineLimit = 1; t.minimumScaleFactor = minScale;
  return t;
}

function addHeader(c, title, th, iconSize = 13, fontSize = 12) {
  const row = c.addStack();
  row.layoutHorizontally(); row.centerAlignContent();
  const img = row.addImage(SFSymbol.named("flame.fill").image);
  img.imageSize = new Size(iconSize, iconSize); img.tintColor = th.accent;
  row.addSpacer(4);
  addLine(row, title, Font.boldSystemFont(fontSize * th.scale), th.primary, 0.75);
}

function addMetricRow(c, label, val, th) {
  const row = c.addStack();
  row.layoutHorizontally(); row.centerAlignContent();
  addLine(row, label, Font.systemFont(10 * th.scale), th.secondary, 0.8);
  row.addSpacer(4);
  addLine(row, val, Font.semiboldSystemFont(11 * th.scale), th.primary, 0.6).rightAlignText();
}

function addBigVal(c, num, unit, th, size = 26) {
  const row = c.addStack();
  row.layoutHorizontally(); row.bottomAlignContent();
  addLine(row, num, Font.boldRoundedSystemFont(size * th.scale), th.primary, 0.6);
  row.addSpacer(3);
  addLine(row, unit, Font.mediumSystemFont(11 * th.scale), th.secondary, 0.8);
}

// 5. 图表绘制
function draw7DayChart(records, w, h, th) {
  const ctx = new DrawContext();
  ctx.size = new Size(w, h); ctx.opaque = false; ctx.respectScreenScale = true;
  const data = records.slice(-7);
  const maxV = Math.max(...data.map((d) => d.usage), 0.5);
  const topP = 18, botP = 18, sideP = 2, ch = h - topP - botP;
  const colW = (w - sideP * 2) / Math.max(data.length, 1);
  const barW = Math.min(14, colW * 0.52);

  const line = new Path();
  line.move(new Point(sideP, topP + ch)); line.addLine(new Point(w - sideP, topP + ch));
  ctx.addPath(line); ctx.setStrokeColor(new Color("#8E8E93", 0.18)); ctx.setLineWidth(1); ctx.strokePath();

  data.forEach((item, i) => {
    const cx = sideP + i * colW + colW / 2;
    const zero = item.usage <= 0;
    const bh = zero ? 3 : Math.max(6, (item.usage / maxV) * ch);
    const y = topP + ch - bh;
    const p = new Path();
    p.addRoundedRect(new Rect(cx - barW / 2, y, barW, bh), 3, 3);
    ctx.addPath(p); ctx.setFillColor(zero ? new Color("#8E8E93", 0.28) : th.accent); ctx.fillPath();

    if (!zero) {
      ctx.setTextColor(th.accent); ctx.setFont(Font.semiboldSystemFont(8.5)); ctx.setTextAlignedCenter();
      ctx.drawTextInRect(item.usage.toFixed(2), new Rect(cx - colW / 2 - 2, Math.max(1, y - 12), colW + 4, 11));
    }
    ctx.setTextColor(new Color("#8E8E93")); ctx.setFont(Font.systemFont(8.5)); ctx.setTextAlignedCenter();
    ctx.drawTextInRect(item.date.slice(8, 10) + "日", new Rect(cx - colW / 2, h - botP + 4, colW, 12));
  });
  return ctx.getImage();
}

function draw30DayChart(records, w, h, th) {
  const ctx = new DrawContext();
  ctx.size = new Size(w, h); ctx.opaque = false; ctx.respectScreenScale = true;
  const data = records.slice(-30);
  const rawMax = Math.max(...data.map((d) => d.usage), 0);
  const maxV = rawMax <= 0 ? 1.0 : Math.ceil(rawMax * 10) / 10;
  const leftP = 26, rightP = 4, topP = 8, botP = 18;
  const cw = w - leftP - rightP, ch = h - topP - botP;

  [{ v: maxV, y: topP }, { v: maxV / 2, y: topP + ch / 2 }, { v: 0, y: topP + ch }].forEach((tk) => {
    const p = new Path();
    p.move(new Point(leftP, tk.y)); p.addLine(new Point(w - rightP, tk.y));
    ctx.addPath(p); ctx.setStrokeColor(new Color("#8E8E93", 0.18)); ctx.setLineWidth(0.75); ctx.strokePath();
    ctx.setTextColor(new Color("#8E8E93")); ctx.setFont(Font.systemFont(8.5)); ctx.setTextAlignedRight();
    ctx.drawTextInRect(tk.v === 0 ? "0" : tk.v.toFixed(1), new Rect(0, tk.y - 5.5, leftP - 4, 11));
  });

  const step = cw / Math.max(data.length, 1);
  const barW = Math.max(3, Math.min(7, step * 0.62));
  data.forEach((item, i) => {
    const cx = leftP + i * step + step / 2;
    const zero = item.usage <= 0;
    const peak = rawMax > 0 && item.usage === rawMax;
    const bh = zero ? 2.5 : Math.max(5, (item.usage / maxV) * ch);
    const p = new Path();
    p.addRoundedRect(new Rect(cx - barW / 2, topP + ch - bh, barW, bh), 2, 2);
    ctx.addPath(p); ctx.setFillColor(zero ? new Color("#8E8E93", 0.22) : peak ? th.peak : th.accent); ctx.fillPath();
  });

  const n = data.length;
  const ticks = n <= 4 ? data.map((_, i) => i) : [0, Math.round((n - 1) / 3), Math.round(((n - 1) * 2) / 3), n - 1];
  ctx.setTextColor(new Color("#8E8E93")); ctx.setFont(Font.systemFont(9));
  ticks.forEach((idx, pos) => {
    const lbl = data[idx].date.slice(5);
    const cx = leftP + idx * step + step / 2, lw = 38, y = h - botP + 4;
    if (pos === 0) { ctx.setTextAlignedLeft(); ctx.drawTextInRect(lbl, new Rect(leftP, y, lw, 12)); }
    else if (pos === ticks.length - 1) { ctx.setTextAlignedRight(); ctx.drawTextInRect(lbl, new Rect(w - rightP - lw, y, lw, 12)); }
    else { ctx.setTextAlignedCenter(); ctx.drawTextInRect(lbl, new Rect(cx - lw / 2, y, lw, 12)); }
  });
  return ctx.getImage();
}

// 6. 三尺寸视图构建
function buildEmptyBindWidget(widget, s, th) {
  widget.setPadding(16, 16, 16, 16);
  widget.addSpacer();
  const r = widget.addStack(); r.addSpacer();
  const img = r.addImage(SFSymbol.named("flame.circle.fill").image);
  img.imageSize = new Size(34, 34); img.tintColor = th.accent;
  r.addSpacer(); widget.addSpacer(8);
  const t1 = widget.addText(s.title || "每日用气");
  t1.font = Font.boldSystemFont(15); t1.textColor = th.primary; t1.centerAlignText();
  widget.addSpacer(4);
  const t2 = widget.addText("点击进入设置\n从 Surge 同步或配置凭证");
  t2.font = Font.systemFont(11.5); t2.textColor = th.secondary; t2.centerAlignText();
  widget.addSpacer();
}

function buildSmallWidget(widget, records, s, th) {
  widget.setPadding(14, 14, 14, 14);
  const latest = records[records.length - 1];
  addHeader(widget, s.title || "每日用气", th, 13, 12.5);
  widget.addSpacer();
  addLine(widget, `最新 ${latest.date}`, Font.systemFont(10 * th.scale), th.secondary, 0.75);
  widget.addSpacer(2);
  addBigVal(widget, latest.usage.toFixed(2), "m³", th, 28);
  widget.addSpacer();
  const div = widget.addStack(); div.size = new Size(0, 1); div.backgroundColor = th.divider; div.addSpacer();
  widget.addSpacer(8);
  addMetricRow(widget, "表读数", `${latest.reading.toFixed(2)} m³`, th);
}

function buildMediumWidget(widget, records, s, th) {
  widget.setPadding(14, 14, 14, 14);
  const week = records.slice(-7), latest = week[week.length - 1];
  const total7d = week.reduce((a, r) => a + r.usage, 0);
  const root = widget.addStack(); root.layoutHorizontally(); root.centerAlignContent();
  const left = root.addStack(); left.layoutVertically(); left.size = new Size(122, 118);
  addHeader(left, s.title || "每日用气", th, 13, 12.5);
  left.addSpacer();
  addLine(left, `最新 ${latest.date}`, Font.systemFont(10 * th.scale), th.secondary, 0.75);
  left.addSpacer(2);
  addBigVal(left, latest.usage.toFixed(2), "m³", th, 24);
  left.addSpacer();
  addMetricRow(left, "表读数", `${latest.reading.toFixed(2)} m³`, th);
  left.addSpacer(3);
  addMetricRow(left, `近${week.length}天`, `${total7d.toFixed(2)} m³`, th);
  root.addSpacer(8);
  const chart = root.addImage(draw7DayChart(week, 174, 118, th));
  chart.resizable = true;
}

function buildLargeWidget(widget, records, s, th) {
  widget.setPadding(14, 15, 14, 15);
  const month = records.slice(-30), latest = month[month.length - 1];
  const total30d = month.reduce((a, r) => a + r.usage, 0);
  const avg = month.length ? total30d / month.length : 0;
  const active = month.filter((r) => r.usage > 0).length;
  const estCost = total30d * (Number(s.unitPrice) || 3.1);
  let peak = month[0]; month.forEach((r) => { if (r.usage > peak.usage) peak = r; });

  const topBar = widget.addStack(); topBar.layoutHorizontally(); topBar.centerAlignContent();
  addHeader(topBar, `${s.title || "每日用气"} · 近30天`, th, 14, 13.5);
  topBar.addSpacer();
  addLine(topBar, `最新 ${latest.date}`, Font.mediumSystemFont(10.5 * th.scale), th.secondary, 0.75);
  widget.addSpacer();

  const kpiRow = widget.addStack(); kpiRow.layoutHorizontally();
  const addKpi = (lbl, val, hi = false) => {
    const card = kpiRow.addStack(); card.layoutVertically(); card.backgroundColor = th.cardBg; card.cornerRadius = 11; card.setPadding(9, 10, 9, 10);
    const r1 = card.addStack(); addLine(r1, lbl, Font.systemFont(10.5 * th.scale), th.secondary, 0.8); r1.addSpacer();
    card.addSpacer(4);
    const r2 = card.addStack(); r2.bottomAlignContent();
    addLine(r2, val, Font.boldRoundedSystemFont(17.5 * th.scale), hi ? th.accent : th.primary, 0.55);
    r2.addSpacer(2); addLine(r2, "m³", Font.systemFont(10 * th.scale), th.secondary, 0.8); r2.addSpacer();
  };
  addKpi("最新用量", latest.usage.toFixed(2), true); kpiRow.addSpacer(8);
  addKpi("表读数", latest.reading.toFixed(2)); kpiRow.addSpacer(8);
  addKpi("30天累计", total30d.toFixed(2));
  widget.addSpacer();

  const chartBox = widget.addStack(); chartBox.layoutVertically();
  const chHead = chartBox.addStack(); chHead.layoutHorizontally(); chHead.centerAlignContent();
  addLine(chHead, "30天趋势 (m³)", Font.semiboldSystemFont(11 * th.scale), th.secondary, 0.8);
  chHead.addSpacer();
  const peakTxt = peak && peak.usage > 0 ? `峰值 ${peak.usage.toFixed(2)} m³ (${peak.date.slice(5)})` : "近30天无用气";
  addLine(chHead, peakTxt, Font.mediumSystemFont(10.5 * th.scale), th.peak, 0.75);
  chartBox.addSpacer(5);
  const chart = chartBox.addImage(draw30DayChart(month, 310, 138, th));
  chart.resizable = true;
  widget.addSpacer();

  const footer = widget.addStack(); footer.layoutHorizontally(); footer.backgroundColor = th.cardBg; footer.cornerRadius = 11; footer.setPadding(9, 12, 9, 12);
  const addStat = (lbl, val) => {
    const col = footer.addStack(); col.layoutVertically();
    const l = col.addStack(); addLine(l, lbl, Font.systemFont(10 * th.scale), th.secondary, 0.8); l.addSpacer();
    col.addSpacer(3);
    const v = col.addStack(); addLine(v, val, Font.semiboldSystemFont(12 * th.scale), th.primary, 0.65); v.addSpacer();
  };
  addStat("日均用气", `${avg.toFixed(2)} m³`); footer.addSpacer(8);
  addStat("用气天数", `${active} / ${month.length} 天`); footer.addSpacer(8);
  addStat(s.showCost ? "30天预估" : "起始读数", s.showCost ? `¥${estCost.toFixed(2)}` : `${month[0].reading.toFixed(2)} m³`);
}

async function renderWidgetForSize(s, family) {
  let active = s;
  let triedSurge = false;

  // 若已开启 Surge 自动同步，或当前尚未配置凭证，先尝试无感同步
  if (active.surgeAutoSync || !isConfigured(active)) {
    triedSurge = true;
    const sync = await syncFromSurge(active);
    if (sync.ok) active = sync.settings;
  }

  const th = getTheme(active);
  const w = new ListWidget();
  w.backgroundGradient = th.gradient;
  w.refreshAfterDate = new Date(Date.now() + Math.max(1, Number(active.refreshHours) || 3) * 3600 * 1000);

  if (!isConfigured(active)) {
    buildEmptyBindWidget(w, active, th);
    return w;
  }

  const days = family === "large" ? 30 : 7;
  let res = await fetchGasData(active, days, true);

  // 若鉴权失效且尚未尝试过 Surge 同步，再补救拉取一次重试
  if (res.authExpired && !triedSurge) {
    const sync = await syncFromSurge(active);
    if (sync.ok && sync.changed) {
      active = sync.settings;
      res = await fetchGasData(active, days, true);
    }
  }

  if (res.error) {
    w.setPadding(14, 14, 14, 14);
    addHeader(w, active.title || "每日用气", th);
    w.addSpacer(8);
    const err = w.addText(res.error);
    err.font = Font.systemFont(12); err.textColor = th.warn;
    return w;
  }

  if (family === "small") buildSmallWidget(w, res.records, active, th);
  else if (family === "large") buildLargeWidget(w, res.records, active, th);
  else buildMediumWidget(w, res.records, active, th);
  return w;
}

// 7. 凭证配置弹窗
async function verifyAndSaveCredentials(cur, next) {
  const userNo = String(next.userNo || "").trim();
  const meterNo = String(next.meterNo || "").trim();
  const cookie = cleanCookieVal(next.cookie);
  if (!userNo || !meterNo || !cookie) {
    const err = new Alert(); err.title = "信息不完整"; err.message = "userNo、meterNo 与 Cookie 三项均不能为空。"; err.addAction("知道了");
    await err.presentAlert(); return { changed: false, settings: cur };
  }
  const res = await fetchGasData({ userNo, meterNo, cookie }, 7, false);
  if (res.error) {
    const w = new Alert(); w.title = "验证未通过"; w.message = `${res.error}\n\n仍要强制保存吗？`; w.addAction("仍然保存"); w.addCancelAction("返回修改");
    if ((await w.presentAlert()) !== 0) return { changed: false, settings: cur };
  } else {
    const latest = res.records[res.records.length - 1];
    const ok = new Alert(); ok.title = "验证并保存成功";
    ok.message = `用户：${maskId(userNo)}\n表具：${maskId(meterNo)}\n最新：${latest.date} · ${latest.usage.toFixed(2)} m³ (读数 ${latest.reading.toFixed(2)} m³)`;
    ok.addAction("好的"); await ok.presentAlert();
  }
  if (cur.meterNo && cur.meterNo !== meterNo) clearMeterCache(cur.meterNo);
  return { changed: true, settings: saveSettings({ ...cur, userNo, meterNo, cookie }) };
}

async function promptSmartPaste(cur) {
  const a = new Alert();
  a.title = "粘贴抓包一键提取";
  a.message = "粘贴包含 queryMeterDate 请求与 Cookie 头的抓包原文或 curl 命令。";
  a.addTextField("在此粘贴抓包原文...", "");
  a.addAction("提取并验证"); a.addCancelAction("取消");
  if ((await a.presentAlert()) !== 0) return { changed: false, settings: cur };
  const p = parsePacketText(a.textFieldValue(0));
  if (!p.userNo && !p.meterNo && !p.cookie) {
    const e = new Alert(); e.title = "未识别到字段"; e.message = "未找到 userNo=、meterNo= 或 logged_in_user=。"; e.addAction("知道了");
    await e.presentAlert(); return { changed: false, settings: cur };
  }
  return await verifyAndSaveCredentials(cur, {
    userNo: p.userNo || cur.userNo, meterNo: p.meterNo || cur.meterNo, cookie: p.cookie || cur.cookie
  });
}

async function promptManualCredentials(cur) {
  const a = new Alert();
  a.title = "手动配置凭证"; a.message = "仅保存在本机钥匙串，不在桌面显示。";
  a.addTextField("用户编号 (userNo)", cur.userNo || "");
  a.addTextField("表具编号 (meterNo)", cur.meterNo || "");
  a.addTextField("logged_in_user Cookie", cur.cookie || "");
  a.addAction("验证并保存");
  if (isConfigured(cur)) a.addDestructiveAction("清空当前凭证");
  a.addCancelAction("取消");
  const idx = await a.presentAlert();
  if (idx === -1) return { changed: false, settings: cur };
  if (isConfigured(cur) && idx === 1) {
    clearMeterCache(cur.meterNo);
    return { changed: true, settings: saveSettings({ ...cur, userNo: "", meterNo: "", cookie: "" }) };
  }
  return await verifyAndSaveCredentials(cur, { userNo: a.textFieldValue(0), meterNo: a.textFieldValue(1), cookie: a.textFieldValue(2) });
}

// 8. 可视化控制台
function buildStateForWeb(s) {
  return { ...s, configured: isConfigured(s), maskedMeter: maskId(s.meterNo) };
}

function buildSettingsHTML(settings) {
  const safeJson = JSON.stringify(buildStateForWeb(settings)).replace(/</g, "\\u003c");
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
<style>
:root{--bg:#F2F2F7;--card:#FFF;--text:#111;--sub:#6E6E73;--div:rgba(60,60,67,.18);--acc:#007AFF;--ok:#34C759;--warn:#FF9500;--err:#FF3B30;--act:#E5E5EA;--inp:#F2F2F7}
@media(prefers-color-scheme:dark){:root{--bg:#000;--card:#1C1C1E;--text:#FFF;--sub:#AEAEB2;--div:rgba(84,84,88,.55);--act:#2C2C2E;--inp:#2C2C2E}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;padding:0 0 36px;background:var(--bg);color:var(--text);font-family:-apple-system,"SF Pro Text","PingFang SC",sans-serif;-webkit-user-select:none}
.hero{text-align:center;padding:22px 16px 8px}.badge{width:50px;height:50px;margin:0 auto 10px;border-radius:14px;background:linear-gradient(135deg,#2F80ED,#56CCF2);display:flex;align-items:center;justify-content:center;font-size:26px}
.ht{font-size:19px;font-weight:700}.hs{font-size:12px;color:var(--sub);margin-top:3px}
.sec{margin:16px 16px 0}.st{font-size:13px;color:var(--sub);padding:0 14px 6px}
.card{background:var(--card);border-radius:12px;overflow:hidden}
.row{display:flex;align-items:center;justify-content:space-between;min-height:46px;padding:10px 16px;position:relative;gap:10px}
.row+.row::before{content:"";position:absolute;top:0;left:16px;right:0;border-top:.5px solid var(--div)}
.click{cursor:pointer}.click:active{background:var(--act)}
.rl{font-size:15px;flex-shrink:0}.rr{display:flex;align-items:center;gap:6px;color:var(--sub);font-size:14px}
.tip{font-size:12px;color:var(--sub);padding:6px 14px 0;line-height:1.45}
.pill{font-size:12px;padding:2px 8px;border-radius:99px;font-weight:600}
.pill.ok{background:rgba(52,199,89,.15);color:var(--ok)}.pill.no{background:rgba(255,149,0,.16);color:var(--warn)}
.err{color:var(--err)}.acc{color:var(--acc);font-weight:600}
.sp{width:15px;height:15px;border:2px solid var(--div);border-top-color:var(--acc);border-radius:50%;animation:s .7s linear infinite;display:none}
.loading{pointer-events:none;opacity:.65}.loading .sp{display:inline-block}.loading .ar{display:none}
@keyframes s{to{transform:rotate(360deg)}}
input[type=text],input[type=number],select{background:transparent;border:none;outline:none;color:var(--text);font-size:15px;text-align:right;-webkit-user-select:auto;max-width:170px}
input[type=number]{width:74px}input[type=color]{width:34px;height:26px;border:1px solid var(--div);border-radius:6px;padding:2px;background:var(--inp)}
input[type=range]{width:105px;accent-color:var(--acc)}#fsVal{width:38px;text-align:right}
input.sw{appearance:none;-webkit-appearance:none;width:46px;height:27px;border-radius:27px;background:rgba(120,120,128,.32);position:relative;transition:.2s}
input.sw::before{content:"";position:absolute;top:2px;left:2px;width:23px;height:23px;border-radius:50%;background:#FFF;box-shadow:0 2px 4px rgba(0,0,0,.2);transition:.2s}
input.sw:checked{background:#34C759}input.sw:checked::before{transform:translateX(19px)}
</style></head><body>
<div class="hero"><div class="badge">🔥</div><div class="ht">杭州燃气小组件</div><div class="hs">v${APP_VERSION} · 支持 Surge 5 自动同步</div></div>

<div class="sec"><div class="st">凭证与自动同步</div><div class="card">
  <div class="row click" id="btnSurge">
    <div class="rl acc">从 Surge 立即同步凭证</div>
    <div class="rr"><span id="bindBadge" class="pill no">未配置</span><span class="sp"></span><span class="ar">›</span></div>
  </div>
  <label class="row"><div class="rl">Surge 无感自动同步</div><div class="rr"><input type="checkbox" class="sw" data-key="surgeAutoSync"/></div></label>
  <div class="row click" id="btnSmart"><div class="rl">粘贴抓包一键提取</div><div class="rr"><span class="sp"></span><span class="ar">›</span></div></div>
  <div class="row click" id="btnManual"><div class="rl">手动配置 / 更新凭证</div><div class="rr"><span id="meterSub">未配置</span><span class="sp"></span><span class="ar">›</span></div></div>
</div><div class="tip">开启 Surge 模块并打开一次微信「每日用气」后，小组件每次刷新都会自动拉取最新 Cookie，彻底免去手动抓包。</div></div>

<div class="sec"><div class="st">预览</div><div class="card">
  <div class="row click pbtn" data-size="small"><div class="rl">小尺寸（最近一日）</div><div class="rr">Small<span class="sp"></span><span class="ar">›</span></div></div>
  <div class="row click pbtn" data-size="medium"><div class="rl">中尺寸（近7天）</div><div class="rr">Medium<span class="sp"></span><span class="ar">›</span></div></div>
  <div class="row click pbtn" data-size="large"><div class="rl">大尺寸（近30天）</div><div class="rr">Large<span class="sp"></span><span class="ar">›</span></div></div>
</div></div>

<div class="sec"><div class="st">显示与计费</div><div class="card">
  <label class="row"><div class="rl">组件标题</div><div class="rr"><input type="text" data-key="title"/></div></label>
  <label class="row"><div class="rl">刷新间隔（小时）</div><div class="rr"><input type="number" min="1" max="24" data-key="refreshHours"/></div></label>
  <label class="row"><div class="rl">大号显示30天预估气费</div><div class="rr"><input type="checkbox" class="sw" data-key="showCost"/></div></label>
  <label class="row"><div class="rl">燃气单价（元/m³）</div><div class="rr"><input type="number" min="0.1" max="20" step="0.01" data-key="unitPrice"/></div></label>
</div></div>

<div class="sec"><div class="st">外观个性化</div><div class="card">
  <label class="row"><div class="rl">外观模式</div><div class="rr"><select data-key="themeMode"><option value="auto">跟随系统</option><option value="light">始终浅色</option><option value="dark">始终深色</option></select></div></label>
  <label class="row"><div class="rl">全局字体缩放</div><div class="rr"><input type="range" min="80" max="115" step="5" data-key="fontScale"/><span id="fsVal">100%</span></div></label>
  <label class="row"><div class="rl">主题强调色</div><div class="rr"><input type="color" data-key="accentColor"/></div></label>
  <label class="row"><div class="rl">30天峰值柱颜色</div><div class="rr"><input type="color" data-key="peakColor"/></div></label>
  <label class="row"><div class="rl">浅色背景渐变</div><div class="rr"><input type="color" data-key="lightBgStart"/><input type="color" data-key="lightBgEnd"/></div></label>
  <label class="row"><div class="rl">深色背景渐变</div><div class="rr"><input type="color" data-key="darkBgStart"/><input type="color" data-key="darkBgEnd"/></div></label>
</div></div>

<div class="sec"><div class="st">维护与重置</div><div class="card">
  <div class="row click" id="btnTest"><div class="rl">测试接口与 Cookie 有效性</div><div class="rr"><span class="sp"></span><span class="ar">›</span></div></div>
  <div class="row click" id="btnResetStyle"><div class="rl">还原默认外观（保留凭证）</div><div class="rr"><span class="ar">›</span></div></div>
  <div class="row click" id="btnResetAll"><div class="rl err">彻底重置组件（清空凭证）</div><div class="rr"><span class="ar">›</span></div></div>
</div></div>

<script>
(function(){
  var st=${safeJson};
  var invoke=function(c,d){window.dispatchEvent(new CustomEvent('GasBridge',{detail:{code:c,data:d}}))};
  function sync(d){
    st=d;
    var bb=document.getElementById('bindBadge'), ms=document.getElementById('meterSub');
    bb.innerText=st.configured?'已就绪':'未配置';
    bb.className=st.configured?'pill ok':'pill no';
    ms.innerText=st.configured?(st.maskedMeter+' · 已存'):'未配置';
    document.querySelectorAll('[data-key]').forEach(function(el){
      var k=el.getAttribute('data-key');
      if(el.type==='checkbox')el.checked=!!st[k];else el.value=st[k]??'';
    });
    document.getElementById('fsVal').innerText=(st.fontScale||100)+'%';
  }
  document.querySelectorAll('[data-key]').forEach(function(el){
    var k=el.getAttribute('data-key');
    var upd=function(save){
      st[k]=el.type==='checkbox'?el.checked:(el.type==='number'||el.type==='range')?Number(el.value):el.value;
      if(k==='fontScale')document.getElementById('fsVal').innerText=st[k]+'%';
      if(save)invoke('saveSettings',st);
    };
    el.addEventListener(el.type==='range'?'input':'change',function(){upd(el.type!=='range')});
    if(el.type==='range')el.addEventListener('change',function(){upd(true)});
  });
  document.getElementById('btnSurge').addEventListener('click',function(){this.classList.add('loading');invoke('surgeSync',null)});
  document.getElementById('btnSmart').addEventListener('click',function(){this.classList.add('loading');invoke('smartPaste',null)});
  document.getElementById('btnManual').addEventListener('click',function(){this.classList.add('loading');invoke('manualBind',null)});
  document.querySelectorAll('.pbtn').forEach(function(b){
    b.addEventListener('click',function(){b.classList.add('loading');invoke('preview',b.getAttribute('data-size'))});
  });
  document.getElementById('btnTest').addEventListener('click',function(){this.classList.add('loading');invoke('testApi',null)});
  document.getElementById('btnResetStyle').addEventListener('click',function(){invoke('resetStyle',null)});
  document.getElementById('btnResetAll').addEventListener('click',function(){invoke('resetAll',null)});
  window.addEventListener('GasWeb',function(e){
    var d=e.detail||{};
    if(d.code==='done')document.querySelectorAll('.loading').forEach(function(el){el.classList.remove('loading')});
    if(d.code==='sync')sync(d.data);
  });
  sync(st);
})();
<\/script></body></html>`;
}

async function presentSettingsPanel() {
  let settings = loadSettings();
  // 打开面板时若开启了 Surge 同步或尚未配置，先静默尝试拉取一次
  if (settings.surgeAutoSync || !isConfigured(settings)) {
    const initSync = await syncFromSurge(settings);
    if (initSync.ok) settings = initSync.settings;
  }

  const wv = new WebView();
  await wv.loadHTML(buildSettingsHTML(settings));
  let closed = false;

  const notify = async (code, data = null) => {
    if (closed) return;
    try {
      const p = JSON.stringify({ code, data }).replace(/</g, "\\u003c");
      await wv.evaluateJavaScript(`window.dispatchEvent(new CustomEvent('GasWeb',{detail:${p}}))`, false);
    } catch (e) {}
  };

  (async () => {
    while (!closed) {
      let msg;
      try {
        msg = await wv.evaluateJavaScript(`(()=>{const c=new AbortController();window.addEventListener('GasBridge',e=>{c.abort();completion(e.detail)},{signal:c.signal})})()`, true);
      } catch (e) { break; }
      if (!msg || closed) break;
      const { code, data } = msg;

      if (code === "saveSettings") {
        settings = saveSettings({ ...data, userNo: settings.userNo, meterNo: settings.meterNo, cookie: settings.cookie });
      } else if (code === "surgeSync") {
        const res = await syncFromSurge(settings);
        const a = new Alert();
        if (res.ok) {
          settings = res.settings;
          await notify("sync", buildStateForWeb(settings));
          const test = await fetchGasData(settings, 7, false);
          if (test.error) {
            a.title = "已从 Surge 同步（但校验未通过）";
            a.message = `表具：${maskId(settings.meterNo)}\n${test.error}`;
          } else {
            const latest = test.records[test.records.length - 1];
            a.title = "Surge 同步并验证成功";
            a.message = `用户：${maskId(settings.userNo)}\n表具：${maskId(settings.meterNo)}\n最新：${latest.date} · ${latest.usage.toFixed(2)} m³\n读数：${latest.reading.toFixed(2)} m³\n\n已自动开启「Surge 无感自动同步」。`;
          }
        } else {
          a.title = "同步失败";
          a.message = res.message + "\n\n请确认 Surge 已启用「杭州燃气 Cookie 自动同步」模块，并已在微信打开过一次「每日用气」。";
        }
        a.addAction("知道了");
        await a.presentAlert();
        await notify("done");
      } else if (code === "smartPaste") {
        const res = await promptSmartPaste(settings);
        if (res.changed) { settings = res.settings; await notify("sync", buildStateForWeb(settings)); }
        await notify("done");
      } else if (code === "manualBind") {
        const res = await promptManualCredentials(settings);
        if (res.changed) { settings = res.settings; await notify("sync", buildStateForWeb(settings)); }
        await notify("done");
      } else if (code === "preview") {
        if (!isConfigured(settings)) {
          const tip = new Alert(); tip.title = "尚未配置凭证"; tip.message = "请先点击「从 Surge 立即同步凭证」或手动配置。";
          tip.addAction("知道了"); await tip.presentAlert(); await notify("done"); continue;
        }
        try {
          const w = await renderWidgetForSize(settings, data);
          if (data === "small") await w.presentSmall();
          else if (data === "large") await w.presentLarge();
          else await w.presentMedium();
        } catch (e) { console.error(e); }
        await notify("done");
      } else if (code === "testApi") {
        const a = new Alert();
        if (!isConfigured(settings)) {
          a.title = "尚未配置凭证"; a.message = "请先从 Surge 同步或手动填写凭证。";
        } else {
          const res = await fetchGasData(settings, 7, false);
          if (res.error) { a.title = res.authExpired ? "Cookie 已过期" : "接口测试失败"; a.message = res.error; }
          else {
            const latest = res.records[res.records.length - 1];
            a.title = "接口与 Cookie 正常";
            a.message = `用户：${maskId(settings.userNo)}\n表具：${maskId(settings.meterNo)}\n拉取：${res.records.length} 天\n最新：${latest.date} · ${latest.usage.toFixed(2)} m³\n读数：${latest.reading.toFixed(2)} m³`;
          }
        }
        a.addAction("知道了"); await a.presentAlert(); await notify("done");
      } else if (code === "resetStyle") {
        const a = new Alert(); a.title = "还原默认外观"; a.message = "将恢复默认颜色与字体，已保存的凭证会保留。";
        a.addAction("确定还原"); a.addCancelAction("取消");
        if ((await a.presentAlert()) === 0) {
          settings = saveSettings({ ...DEFAULT_SETTINGS, userNo: settings.userNo, meterNo: settings.meterNo, cookie: settings.cookie, surgeAutoSync: settings.surgeAutoSync });
          await notify("sync", buildStateForWeb(settings));
        }
      } else if (code === "resetAll") {
        const a = new Alert(); a.title = "彻底重置组件"; a.message = "将清空本地保存的全部凭证、缓存及外观设置。";
        a.addDestructiveAction("确认重置"); a.addCancelAction("取消");
        if ((await a.presentAlert()) === 0) {
          clearMeterCache(settings.meterNo);
          try { if (Keychain.contains(SETTINGS_KEY)) Keychain.remove(SETTINGS_KEY); } catch (e) {}
          settings = { ...DEFAULT_SETTINGS };
          await notify("sync", buildStateForWeb(settings));
        }
      }
    }
  })();

  await wv.present();
  closed = true;
}

// 9. 主入口
if (config.runsInWidget) {
  Script.setWidget(await renderWidgetForSize(loadSettings(), config.widgetFamily || "medium"));
} else {
  await presentSettingsPanel();
}
Script.complete();
// ====== 代码结束 ======
