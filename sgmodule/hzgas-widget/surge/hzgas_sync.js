// Surge 5 杭州燃气凭证自动捕获与同步脚本 (hzgas_sync.js)
const STORE_KEY = "hzgas_widget_creds_v1";

function getHeader(headers, name) {
  const target = name.toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) return headers[k];
  }
  return "";
}

function readStore() {
  try {
    const raw = $persistentStore.read(STORE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

try {
  const url = ($request && $request.url) || "";
  const headers = ($request && $request.headers) || {};

  // 分支 A：响应 Scriptable 的本机拉取请求（直接返回本地存储，不发往公网）
  if (url.indexOf("/__hzgas_surge_sync") !== -1) {
    if (getHeader(headers, "x-hzgas-bridge") !== "scriptable") {
      $done({
        response: {
          status: 403,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({ ok: false, message: "forbidden" })
        }
      });
    } else {
      const data = readStore();
      $done({
        response: {
          status: 200,
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify(
            data && data.cookie
              ? { ok: true, data }
              : { ok: false, message: "尚未捕获到凭证，请先在微信打开一次「每日用气」" }
          )
        }
      });
    }
  } else {
    // 分支 B：监听微信「每日用气」请求并提取最新凭证
    // 跳过 Scriptable 小组件自身的请求，并剔除标记头，防止旧 Cookie 反向覆盖
    if (getHeader(headers, "x-from-widget") === "1") {
      const cleanHeaders = { ...headers };
      for (const k of Object.keys(cleanHeaders)) {
        if (k.toLowerCase() === "x-from-widget") delete cleanHeaders[k];
      }
      $done({ headers: cleanHeaders });
    } else {
      const userMatch = url.match(/[?&]userNo=([^&]+)/i);
      const meterMatch = url.match(/[?&]meterNo=([^&]+)/i);
      const cookieHeader = getHeader(headers, "cookie");
      const cookieMatch = cookieHeader.match(/logged_in_user=([^;\s]+)/i);

      if (userMatch && meterMatch && cookieMatch) {
        const next = {
          userNo: decodeURIComponent(userMatch[1]),
          meterNo: decodeURIComponent(meterMatch[1]),
          cookie: cookieMatch[1],
          updatedAt: Date.now()
        };
        const prev = readStore();
        const changed =
          !prev ||
          prev.userNo !== next.userNo ||
          prev.meterNo !== next.meterNo ||
          prev.cookie !== next.cookie;

        // Surge 5.x 需写入字符串
        $persistentStore.write(JSON.stringify(next), STORE_KEY);

        if (changed) {
          const mask = (s) => (s.length <= 8 ? s : s.slice(0, 4) + "****" + s.slice(-4));
          $notification.post(
            "杭州燃气凭证已自动更新",
            `表具 ${mask(next.meterNo)}`,
            "Scriptable 小组件下次刷新时将自动同步。"
          );
        }
      }
      $done({});
    }
  }
} catch (e) {
  console.log("[hzgas_sync] error: " + e);
  $done({});
}
