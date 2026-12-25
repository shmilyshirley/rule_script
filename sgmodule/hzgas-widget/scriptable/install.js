// Scriptable 通用脚本仓库自动安装器 (install.js)
// 功能：自动扫描 GitHub 指定目录下的全部 .js 脚本，支持一键全装或单选安装
(async () => {
  const CONFIG = {
    owner: "shmilyshirley",
    repo: "rule_script",
    branch: "main",
    // 如果把 scriptable 移到仓库根目录，这里改成 "scriptable"
    targetDir: "sgmodule/hzgas-widget/scriptable",
    // 可选：把英文文件名映射为更直观的中文脚本名（也可在脚本顶部写 // @name 中文名）
    nameMap: {
      "hzgas_widget.js": "杭州燃气小组件"
    }
  };

  // 自动识别 iCloud 或本地存储
  let fm;
  try {
    fm = module.filename.includes("iCloud") ? FileManager.iCloud() : FileManager.local();
  } catch (e) {
    fm = FileManager.local();
  }

  // 1. 通过 GitHub Contents API 自动获取目录下全部 .js 文件
  async function fetchScriptList() {
    const apiUrl = `https://api.github.com/repos/${CONFIG.owner}/${CONFIG.repo}/contents/${CONFIG.targetDir}?ref=${CONFIG.branch}`;
    const req = new Request(apiUrl);
    req.timeoutInterval = 15;
    req.headers = {
      "Accept": "application/vnd.github.v3+json",
      "User-Agent": "Scriptable-Installer"
    };
    const raw = await req.loadString();
    const code = req.response ? req.response.statusCode : 0;
    if (code !== 200) {
      throw new Error(`目录读取失败 (HTTP ${code})，请确认仓库为 Public 且网络可访问 GitHub API`);
    }
    const items = JSON.parse(raw);
    if (!Array.isArray(items)) throw new Error("目标路径不是文件夹");

    return items
      .filter((it) => it.type === "file" && it.name.endsWith(".js") && it.name.toLowerCase() !== "install.js")
      .map((it) => ({
        fileName: it.name,
        path: it.path,
        rawUrl: it.download_url,
        cdnUrl: `https://fastly.jsdelivr.net/gh/${CONFIG.owner}/${CONFIG.repo}@${CONFIG.branch}/${it.path}`
      }));
  }

  // 2. 下载单个脚本（jsDelivr 优先，GitHub Raw 兜底）
  async function downloadCode(item) {
    const urls = [item.cdnUrl, item.rawUrl];
    let lastErr = "";
    for (const u of urls) {
      try {
        const req = new Request(`${u}?t=${Date.now()}`);
        req.timeoutInterval = 15;
        const text = await req.loadString();
        const code = req.response ? req.response.statusCode : 0;
        if (code === 200 && text && text.trim().length > 20 && !text.trim().startsWith("<")) {
          return text;
        }
        lastErr = `HTTP ${code}`;
      } catch (e) {
        lastErr = e.message;
      }
    }
    throw new Error(lastErr || "下载失败");
  }

  // 3. 解析保存名并写入本地（优先读脚本内的 // @name 注释 -> nameMap -> 原文件名）
  function resolveSaveName(item, codeText = "") {
    if (codeText) {
      const m = codeText.match(/^\s*\/\/\s*@name\s+(.+)$/m);
      if (m && m[1].trim()) return m[1].trim();
    }
    if (CONFIG.nameMap[item.fileName]) return CONFIG.nameMap[item.fileName];
    return item.fileName.replace(/\.js$/i, "");
  }

  async function installOne(item) {
    const codeText = await downloadCode(item);
    const saveName = resolveSaveName(item, codeText);
    const dest = fm.joinPath(fm.documentsDirectory(), `${saveName}.js`);
    const existed = fm.fileExists(dest);
    fm.writeString(dest, codeText);
    return { saveName, existed };
  }

  // 4. 拉取目录并渲染交互列表
  let scripts;
  try {
    scripts = await fetchScriptList();
  } catch (e) {
    const a = new Alert();
    a.title = "扫描脚本目录失败";
    a.message = e.message;
    a.addAction("知道了");
    await a.presentAlert();
    Script.complete();
    return;
  }

  if (!scripts.length) {
    const a = new Alert();
    a.title = "未发现脚本";
    a.message = `目录 ${CONFIG.targetDir} 下没有可安装的 .js 文件。`;
    a.addAction("知道了");
    await a.presentAlert();
    Script.complete();
    return;
  }

  const table = new UITable();
  table.showSeparators = true;

  function renderTable() {
    table.removeAllRows();

    // 顶部操作：一键下载/更新全部
    const allRow = new UITableRow();
    allRow.height = 58;
    allRow.dismissOnSelect = false;
    const allCell = allRow.addText(
      `一键安装 / 更新全部脚本（共 ${scripts.length} 个）`,
      `仓库：${CONFIG.owner}/${CONFIG.repo}`
    );
    allCell.titleFont = Font.boldSystemFont(15);
    allCell.titleColor = new Color("#007AFF");
    allCell.subtitleFont = Font.systemFont(11);
    allCell.subtitleColor = Color.gray();
    allRow.onSelect = async () => {
      const okList = [];
      const failList = [];
      for (const item of scripts) {
        try {
          const r = await installOne(item);
          okList.push(`${r.saveName}（${r.existed ? "已更新" : "新安装"}）`);
        } catch (e) {
          failList.push(`${item.fileName}：${e.message}`);
        }
      }
      renderTable();
      table.reload();
      const a = new Alert();
      a.title = failList.length ? "部分安装完成" : "全部安装成功";
      a.message =
        (okList.length ? "成功：\n" + okList.join("\n") : "") +
        (failList.length ? "\n\n失败：\n" + failList.join("\n") : "");
      a.addAction("知道了");
      await a.presentAlert();
    };
    table.addRow(allRow);

    // 逐个列出扫描到的脚本
    scripts.forEach((item) => {
      const guessName = resolveSaveName(item);
      const localPath = fm.joinPath(fm.documentsDirectory(), `${guessName}.js`);
      const installed = fm.fileExists(localPath);

      const row = new UITableRow();
      row.height = 54;
      row.dismissOnSelect = false;
      const cell = row.addText(
        guessName,
        `${item.fileName} · ${installed ? "已安装（点击更新）" : "未安装（点击下载）"}`
      );
      cell.titleFont = Font.mediumSystemFont(15);
      cell.subtitleFont = Font.systemFont(11);
      cell.subtitleColor = installed ? new Color("#34C759") : Color.gray();

      row.onSelect = async () => {
        try {
          const r = await installOne(item);
          renderTable();
          table.reload();
          const a = new Alert();
          a.title = r.existed ? "更新成功" : "安装成功";
          a.message = `脚本「${r.saveName}」已写入本地。`;
          a.addAction("立即运行");
          a.addCancelAction("留在列表");
          if ((await a.presentAlert()) === 0) {
            Safari.open("scriptable:///run/" + encodeURIComponent(r.saveName));
          }
        } catch (e) {
          const a = new Alert();
          a.title = "下载失败";
          a.message = `${item.fileName}：${e.message}`;
          a.addAction("知道了");
          await a.presentAlert();
        }
      };
      table.addRow(row);
    });
  }

  renderTable();
  await table.present(false);
  Script.complete();
})();
