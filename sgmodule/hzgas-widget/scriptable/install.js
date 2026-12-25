// 杭州燃气小组件 · 一键在线安装/更新脚本 (install.js)
(async () => {
  const SCRIPT_NAME = "杭州燃气小组件";
  const SOURCES = [
    {
      name: "jsDelivr 加速节点",
      url: "https://fastly.jsdelivr.net/gh/shmilyshirley/rule_script@main/sgmodule/hzgas-widget/scriptable/hzgas_widget.js"
    },
    {
      name: "GitHub 源站",
      url: "https://raw.githubusercontent.com/shmilyshirley/rule_script/main/sgmodule/hzgas-widget/scriptable/hzgas_widget.js"
    }
  ];

  // 自动识别 Scriptable 当前使用的是 iCloud 还是本机存储
  let fm;
  try {
    fm = module.filename.includes("iCloud") ? FileManager.iCloud() : FileManager.local();
  } catch (e) {
    fm = FileManager.local();
  }

  let downloaded = "";
  let usedSource = "";
  let lastError = "";

  for (const src of SOURCES) {
    try {
      const req = new Request(`${src.url}?t=${Date.now()}`);
      req.timeoutInterval = 15;
      const text = await req.loadString();
      const status = req.response ? req.response.statusCode : 0;
      // 校验返回为有效脚本，避免写入 404 HTML 错误页
      if (status === 200 && text && text.length > 500 && !text.trim().startsWith("<") && text.includes("HZGasWidget")) {
        downloaded = text;
        usedSource = src.name;
        break;
      }
      lastError = `${src.name} 返回异常 (HTTP ${status})`;
    } catch (e) {
      lastError = `${src.name} 请求失败: ${e.message}`;
    }
  }

  if (!downloaded) {
    const err = new Alert();
    err.title = "安装失败";
    err.message = `拉取小组件脚本失败，请检查网络或代理后重试。\n\n详情：${lastError}`;
    err.addAction("知道了");
    await err.presentAlert();
    Script.complete();
    return;
  }

  const filePath = fm.joinPath(fm.documentsDirectory(), `${SCRIPT_NAME}.js`);
  const isUpdate = fm.fileExists(filePath);
  fm.writeString(filePath, downloaded);

  const ok = new Alert();
  ok.title = isUpdate ? "更新成功" : "安装成功";
  ok.message =
    `已通过 ${usedSource} ${isUpdate ? "更新" : "安装"}「${SCRIPT_NAME}」。\n` +
    (isUpdate ? "您已保存的凭证与外观配置已自动保留。" : "临时新建的脚本之后可直接删除。");
  ok.addAction("立即打开配置");
  ok.addCancelAction("稍后");

  if ((await ok.presentAlert()) === 0) {
    Safari.open("scriptable:///run/" + encodeURIComponent(SCRIPT_NAME));
  }
  Script.complete();
})();
