/*
 * 文案层：在页面渲染后把界面文字换成当前语言。
 *
 * 设计取舍：不动上游 React 源码，只在这里做一层「词典 + 槽位模板」替换。
 * 上游更新（合并/摘提交）不会和文案改动冲突；两套词典都是纯数据，在
 * patches/i18n/ 下维护：
 *
 *   zh-CN.json  源文案 → 中文
 *   en-US.json  同一批键 → 英文
 *
 * 两份文件**键完全一致**：每一句界面文案在两种语言里都有一条，缺一条
 * scripts/i18n-audit.mjs --check 会让构建失败。键是源码里的原字符串
 * （上游英文 + 本分支自己写的中文），所以不需要在 React 里塞 ID。
 *
 * 两种模式，由 localStorage 里 audream.ui-prefs 的 lang 决定：
 *   zh（默认）——把上游英文换成中文；
 *   en        ——把本分支自己写的中文换成英文（英文源原样保留）。
 *
 * 三套匹配机制，对应源码里三种字符串形态：
 *   1. 精确匹配：独立文本节点、placeholder/title/aria-label/alt、toast 文案。
 *   2. 槽位模板：一句被内联元素（链接、代码）切断的文案，键形如
 *      "Weights download from {0} under your account."，{0} 是那个内联元素。
 *   3. 运行期模板：源码里 `Download ${name}` 这种拼出来的句子，键形如
 *      "Download {*}"，值里用 {1} {2} 引用插入值。
 *
 * 覆盖范围：文本节点 + 属性；动态内容（React 重渲染、弹窗、列表）由
 * MutationObserver 补译。
 *
 * 调试：地址栏加 ?i18n=report，页面上会浮出一个红框，列出当前语言下
 * 「还没译到」的文字，用来验收覆盖；平时不启用。
 */
(function () {
  "use strict";

  var ATTRS = ["placeholder", "title", "aria-label", "alt", "label", "aria-description"];
  var INLINE = {
    A: 1, CODE: 1, B: 1, STRONG: 1, EM: 1, I: 1, SPAN: 1, KBD: 1, ABBR: 1,
    SMALL: 1, SUP: 1, SUB: 1, MARK: 1, S: 1, U: 1, INS: 1, DEL: 1, FONT: 1,
    // 句子中间夹一个按钮（"…until you grant a permission. [Show device names].
    // Nothing is recorded…"）也是内联槽位：不认它，这句就只剩逐节点翻译，
    // 前后两句都自带句号，屏幕上就是「设备名称。。不会录制…」。
    BUTTON: 1
  };

  var CATALOGS = { zh: "/i18n/zh-CN.json", en: "/i18n/en-US.json" };

  var dictionary = null;   // 全部键值：精确条目、{0} 模板、{*} 模板混在一张表里
  var exact = Object.create(null);   // 不含 {0} / {*} 的条目
  var templates = Object.create(null); // 含 {0} 的条目（元素内联槽位）
  var patterns = [];       // 含 {*} 的条目，编译成带捕获组的正则
  var patternIndex = Object.create(null); // 首词 → 正则下标，避免每次都跑几百条
  var loosePatterns = [];  // 开头就是 {*} 或没有首词的
  var mode = "zh";
  var applying = false;

  // 带变量的文案：整句匹配不到词典时按规则替换。
  var zhRules = [
    [/^Download (.+)$/, "下载 $1"],
    [/^Load (.+)$/, "加载 $1"],
    [/^Installed · (\d+)$/, "已安装 · $1"],
    [/^(\d+) sounds?$/, "$1 个声音"],
    // 计数括号：源码里写成 `All (3)` / `脚本 (2)` 这种单串，中文用全角括号。
    [/^All \((\d+)\)$/, "全部（$1）"],
    [/^Script \((\d+)\)$/, "脚本（$1）"],
    [/^Music & SFX \((\d+)\)$/, "音乐与音效（$1）"],
    [/^([\u4e00-\u9fff·]+) \((\d+)\)$/, "$1（$2）"],
    [/^by (.+), Installed\. Show details$/, "作者 $1，已安装。显示详情"],
    [/^by (.+), Not installed\. Show details$/, "作者 $1，未安装。显示详情"],
    [/^Device: (.+), (.+) VRAM\. Show details\.$/, "设备：$1，显存 $2。显示详情"],
    [/^Profile: (.+)$/, "配置：$1"],
    [/^(\d+) \/ ([\d,]+) characters$/, "$1 / $2 字符"],
    [/^Checked (.+) ago\.$/, "$1前检查。"],
    [/^You are on the latest version \((.+)\)\.$/, "已是最新版本（$1）。"],
    [/^Completed (.+)\.$/, "完成了 $1。"],
    [/^GPU detected: (.+)$/, "检测到 GPU：$1"],
    [/^Using on the (.+) backend\.$/, "使用 $1 后端。"],
    [/^(\d+) voices?$/, "$1 个音色"],
    [/^(\d+) all-time$/, "累计 $1"],
    [/^(\d+) ever connected$/, "曾连接 $1"],
    [/^Showing (\d+) of (\d+) lines\..*$/, "显示 $1 / $2 行。"],
    // 「10 of 50」「1:23 of 4:56」「3.0 MB of 5.0 GB」：以前靠词典里那条宽模板
    // `{*} of {*}`，而它匹配的是整句，于是任何含 " of " 的英文句子都被劈成
    // 两半（"no working copy of it" → "no working copy / it"）。改成只认数字
    // 和体积/时间两端，句子就交给正常翻译（或原样保留）。
    [/^([\d:.,]+(?: ?[KMGT]i?B)?) of ([\d:.,]+(?: ?[KMGT]i?B)?)$/, "$1 / $2"],
    [/^Sampling steps: (.+)\. Change steps\.$/, "采样步数：$1。点击修改。"],
    [/^CFG scale: (.+)\. Change guidance\.$/, "CFG 强度：$1。点击修改。"],
    [/^(\d+) steps$/, "$1 步"],
    // formatDuration 的一分钟内形式："11s" / "0.4s"
    [/^(\d+(?:\.\d+)?)\s*s$/, "$1 秒"],
    // 序数后缀：ordinal() 返回 "3rd"/"4th" 这种整体，只保留数字
    [/^(\d+)(?:st|nd|rd|th)$/, "$1"],
    // 计数类只认「数字 + 名词」：宽模板 `{*} voice{*}` 会把
    // "RVC voice conversion (audio.cpp)" 这种模型名也吃掉。
    [/^(\d[\d,.]*) voices?$/, "$1 个音色"],
    [/^(\d[\d,.]*) clips?$/, "$1 个片段"],
    [/^(\d[\d,.]*) lines?$/, "$1 行"],
    [/^(\d[\d,.]*) notes?$/, "$1 个音符"],
    [/^(\d[\d,.]*) jobs?$/, "$1 个任务"],
    [/^(\d[\d,.]*) calls?$/, "$1 次调用"],
    [/^(\d[\d,.]*) tracks?$/, "$1 首"],
    [/^(.*), Installed\. Show details$/, "$1，已安装。显示详情"],
    [/^(.*), Not installed\. Show details$/, "$1，未安装。显示详情"],
    [/^Estimated VRAM no more than this GPU's (.+) GB\.$/, "估算显存不超过本卡 $1 GB。"],
    [/^One model each for sound effects, music and voice.*$/, "为这台机器各挑了一个音效、音乐、语音模型，只选可商用许可；下面的列表……"],
    [/^(\d+) of (\d+)$/, "$1 / $2"]
  ];

  // 英文模式下，本分支自己写的中文里带变量的那几句。
  var enRules = [
    [/^两个下载源都有（当前用 (.+)），按上面的「下载源」选$/, "On both sources (now using $1) — the download source above decides"],
    [/^只在一边发布，固定用 (.+) 下载$/, "Published on one source only: $1"],
    [/^下载源 (.+)$/, "Source $1"],
    [/^移除 (.+) 的权重$/, "Remove $1's weights"],
    [/^下载 (.+)$/, "Download $1"],
    [/^已下载：$/, "Downloaded:"],
    [/^上次下载失败：(.*)$/, "Last download failed: $1"],
    [/^安装失败：(.*)$/, "Install failed: $1"],
    [/^本机内置版本：(.*)$/, "Built-in version: $1"],
    [/^正在导出到 (.+)$/, "Exporting to $1"],
    [/^（来自 OTEL_EXPORTER_OTLP_ENDPOINT）/, "(from OTEL_EXPORTER_OTLP_ENDPOINT)"],
    [/^设置页面$/, "Settings pages"],
    [/^设置$/, "Settings"]
  ];

  var hasOwn = Object.prototype.hasOwnProperty;

  function norm(value) {
    return String(value).replace(/\s+/g, " ").trim();
  }

  function escapeRe(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /** 当前语言下「这段文字值得翻」的判据：中文模式只看拉丁，英文模式只看汉字。 */
  function looksTranslatable(value) {
    return mode === "en" ? /[\u4e00-\u9fff]/.test(value) : /[A-Za-z]/.test(value);
  }

  /* 值的占位符顺序：tpl 必须 0,1,2…；dyn 允许任意顺序，这里只负责取编号 */
  function slotParts(value) {
    var parts = [];
    var indices = [];
    var re = /\{(\d+)\}/g;
    var last = 0;
    var m;
    while ((m = re.exec(value))) {
      parts.push(value.slice(last, m.index));
      indices.push(Number(m[1]));
      last = m.index + m[0].length;
    }
    parts.push(value.slice(last));
    return { parts: parts, indices: indices };
  }

  function compilePatterns(map) {
    for (var key in map) {
      if (!hasOwn.call(map, key)) continue;
      var value = map[key];
      if (typeof value !== "string") continue;
      if (key.indexOf("{*}") >= 0) {
        var chunks = key.split("{*}");
        var source = "";
        for (var i = 0; i < chunks.length; i++) {
          source += escapeRe(chunks[i]);
          if (i < chunks.length - 1) source += "(.+?)";
        }
        var entry = { re: new RegExp("^" + source + "$", "d"), value: value, holes: chunks.length - 1, key: key };
        var word = firstWord(key);
        if (word) {
          if (!patternIndex[word]) patternIndex[word] = [];
          patternIndex[word].push(entry);
        } else {
          loosePatterns.push(entry);
        }
      } else if (key.indexOf("{0}") >= 0) {
        var slots = slotParts(key).indices;
        var valueSlots = slotParts(value).indices;
        var ordered = slots.length === valueSlots.length && valueSlots.every(function (n, i) { return n === i; });
        if (slots.every(function (n, i) { return n === i; }) && ordered) {
          templates[key] = value;
        }
      } else {
        exact[key] = value;
      }
    }
    // 越具体的模板越先试："Delete session {*}" 必须排在 "Delete {*}" 前面，
    // 否则整句会被更短的那条吃掉（前缀挑对了、后半句没译）。键越长 = 字面量越多。
    var byLength = function (a, b) { return b.key.length - a.key.length; };
    for (var bucket in patternIndex) patternIndex[bucket].sort(byLength);
    loosePatterns.sort(byLength);
  }

  function firstWord(key) {
    var head = key.split("{*}")[0];
    var m = /^[A-Za-z][A-Za-z'’-]*/.exec(head);
    return m ? m[0].toLowerCase() : "";
  }

  function fillPattern(entry, match) {
    var value = entry.value;
    var out = value.replace(/\{(\d+)\}/g, function (all, num) {
      var index = Number(num);
      if (index < 1 || index >= match.length) return all;
      var captured = match[index];
      // 英文复数后缀（`{n === 1 ? "" : "s"}`）在中文里没有对应形态：
      // 单独一个 "s" 的插入值直接吞掉，否则句尾会多挂一个字母。
      if (captured === "s") return "";
      return captured;
    });
    return out;
  }

  /* 单段匹配：精确 → 运行期模板 → 手写规则 */
  function translateOne(value) {
    if (!dictionary || typeof value !== "string" || !value) return null;
    if (hasOwn.call(exact, value)) return exact[value];

    var source = value;
    var buckets = [];
    var word = firstWord(source);
    if (word && patternIndex[word]) buckets.push(patternIndex[word]);
    if (loosePatterns.length) buckets.push(loosePatterns);
    for (var b = 0; b < buckets.length; b++) {
      var list = buckets[b];
      for (var i = 0; i < list.length; i++) {
        var match = list[i].re.exec(source);
        if (match) return fillPattern(list[i], match);
      }
    }

    var rules = mode === "en" ? enRules : zhRules;
    for (var r = 0; r < rules.length; r++) {
      if (rules[r][0].exec(source)) return source.replace(rules[r][0], rules[r][1]);
    }
    return null;
  }

  /**
   * 「7h ago · 3.0 MB」「MiniMax Music 3 · 11s · seed 424242 · 24 steps」这类
   * 由 `.join(" · ")` 拼出来的副标题：整串匹配不到，就逐段译再拼回去。
   * 只按 " · " 拆，且只有在某一段真被译到时才改写，避免误动普通句子。
   */
  function translateCompound(value) {
    if (value.indexOf(" \u00b7 ") < 0) return null;
    var segments = value.split(" \u00b7 ");
    var changed = false;
    var out = [];
    for (var i = 0; i < segments.length; i++) {
      var raw = segments[i];
      var core = raw.replace(/^\s+|\s+$/g, "");
      var hit = core ? translateOne(core) : null;
      if (hit !== null && hit !== core) {
        changed = true;
        out.push(raw.replace(core, hit));
      } else {
        out.push(raw);
      }
    }
    return changed ? out.join(" \u00b7 ") : null;
  }

  function translate(value) {
    if (!dictionary || typeof value !== "string" || !value) return null;
    // 多行文本（side bar 的 tooltip 是「标题\n2 sounds · 6h ago」）逐行译。
    if (value.indexOf("\n") >= 0) {
      var lines = value.split("\n");
      var changed = false;
      var out = [];
      for (var i = 0; i < lines.length; i++) {
        var hit = lines[i] ? translate(lines[i]) : null;
        if (hit !== null && hit !== lines[i]) { changed = true; out.push(hit); }
        else out.push(lines[i]);
      }
      if (changed) return out.join("\n");
    }
    // `.join(" · ")` 拼出来的副标题先按段译：整串去匹配很容易被一条宽松模板吃掉
    // （`{*} MB` 曾经把「7h ago · 3.0 MB」整条吃成原样）。
    var compound = translateCompound(value);
    if (compound !== null) return compound;
    return translateOne(value);
  }

  /* ---------- 文本节点 ---------- */

  function translateTextNode(node) {
    var raw = node.nodeValue;
    if (!raw) return;
    // 引号：中文模式把西文弯引号换成「」，否则「片段：「」这类半句会露出英文引号。
    if (mode === "zh" && /^[\s\u201c\u201d]*$/.test(raw) && /[\u201c\u201d]/.test(raw)) {
      node.nodeValue = raw.replace(/\u201c/g, "\u300c").replace(/\u201d/g, "\u300d");
      return;
    }
    // 孤立的半角句点：中文句子里已经用了「。」，英文源里那个独立的 "." 节点要吞掉，
    // 否则「访问令牌已在 设置 里填好了。」后面会多一个小圆点。
    if (mode === "zh" && /^\s*[.]\s*$/.test(raw)) {
      var prevSib = node.previousSibling;
      var prevText =
        prevSib && prevSib.nodeType === 3
          ? prevSib.nodeValue
          : prevSib && prevSib.nodeType === 1
            ? prevSib.textContent || ""
            : "";
      if (/[\u4e00-\u9fff\u3002\uff09\u300d]\s*$/.test(prevText)) {
        node.nodeValue = "";
        return;
      }
    }
    // 孤立的小写 "s"：JSX 里 `{n} sound{n === 1 ? "" : "s"}` 把复数后缀单独
    // 成一个文本节点，前面的名词译成中文后它没有对应形态，留着就是「3 个声音s」。
    // 只在它紧跟在中文后面时才吞掉，英文句子里的 s 不动。
    if (mode === "zh" && /^\s*s\s*$/.test(raw)) {
      var before = node.previousSibling;
      var beforeText =
        before && before.nodeType === 3
          ? before.nodeValue
          : before && before.nodeType === 1
            ? before.textContent || ""
            : "";
      if (/[\u4e00-\u9fff\u3002\uff09\u300d]\s*$/.test(beforeText)) {
        node.nodeValue = "";
        return;
      }
    }
    if (!looksTranslatable(raw)) return;
    var match = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
    if (!match) return;
    var core = match[2];
    if (!core) return;
    var hit = translate(core);
    if (hit !== null && hit !== core) node.nodeValue = match[1] + hit + match[3];
  }

  /* ---------- 被内联元素切断的整句 ---------- */

  function buildTemplate(element) {
    var kids = element.childNodes;
    var buffer = "";
    var slots = [];
    var texts = [];
    for (var i = 0; i < kids.length; i++) {
      var kid = kids[i];
      if (kid.nodeType === 3) {
        buffer += kid.nodeValue;
        texts.push(kid);
      } else if (kid.nodeType === 1 && INLINE[kid.tagName]) {
        buffer += "{" + slots.length + "}";
        slots.push(kid);
      } else {
        return null;
      }
    }
    if (!slots.length) return null;
    if (texts.length !== slots.length + 1) return null;
    return { key: norm(buffer), slots: slots, texts: texts };
  }

  function applyTemplate(element) {
    var built = buildTemplate(element);
    if (!built) return false;
    if (!hasOwn.call(templates, built.key)) return false;
    var parts = slotParts(templates[built.key]).parts;
    if (parts.length !== built.texts.length) return false;
    for (var i = 0; i < parts.length; i++) {
      if (built.texts[i].nodeValue !== parts[i]) built.texts[i].nodeValue = parts[i];
    }
    return true;
  }

  /* ---------- 一段连续文本节点（数字/计数插值把一句话拆成多节） ---------- */

  function applyRun(element) {
    var kids = element.childNodes;
    var texts = [];
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].nodeType !== 3) return false;
      texts.push(kids[i]);
    }
    if (texts.length < 2) return false;

    var concat = "";
    var starts = [];
    for (var t = 0; t < texts.length; t++) {
      starts.push(concat.length);
      concat += texts[t].nodeValue;
    }
    if (!looksTranslatable(concat)) return false;
    // 带「 · 」的副标题（"2 sounds · 6h ago"）：整段匹配容易被一条宽松模板吃掉，
    // 先按「 · 」切段，段边界正好落在节点边界上时逐段译、逐段写回。
    if (concat.indexOf(" \u00b7 ") >= 0) {
      var chunks = concat.split(" \u00b7 ");
      var results = [];
      var cursor = 0;
      var aligned2 = true;
      for (var ci = 0; ci < chunks.length; ci++) {
        var chunk = chunks[ci];
        var cfrom = concat.indexOf(chunk, cursor);
        if (cfrom < 0) { aligned2 = false; break; }
        var cto = cfrom + chunk.length;
        var nf = starts.indexOf(cfrom);
        var nt = cto === concat.length ? texts.length : starts.indexOf(cto);
        if (nf < 0 || nt < 0 || nt <= nf) { aligned2 = false; break; }
        var ccore = chunk.replace(/^\s+|\s+$/g, "");
        var chit = ccore ? translateOne(ccore) : null;
        if (chit !== null && chit !== ccore) results.push([nf, nt, chunk.replace(ccore, chit)]);
        cursor = cto + (ci < chunks.length - 1 ? 3 : 0);
      }
      if (aligned2 && results.length) {
        for (var ri = 0; ri < results.length; ri++) {
          texts[results[ri][0]].nodeValue = results[ri][2];
          for (var rj = results[ri][0] + 1; rj < results[ri][1]; rj++) texts[rj].nodeValue = "";
        }
        return true;
      }
      return false;
    }

    var word = firstWord(concat);
    var buckets = [];
    if (word && patternIndex[word]) buckets.push(patternIndex[word]);
    if (loosePatterns.length) buckets.push(loosePatterns);

    for (var b = 0; b < buckets.length; b++) {
      var list = buckets[b];
      for (var k = 0; k < list.length; k++) {
        var entry = list[k];
        var match = entry.re.exec(concat);
        if (!match || !match.indices) continue;
        // 插入值必须原样保留在原来的节点上：捕获组要正好落在节点边界上。
        var dynamic = [];
        var ranges = [];        // 捕获组 g → 覆盖的节点下标
        var aligned = true;
        for (var g = 1; g < match.indices.length; g++) {
          var range = match.indices[g];
          ranges[g] = null;
          if (!range) continue;
          var from = starts.indexOf(range[0]);
          var end = range[1] === concat.length ? texts.length : starts.indexOf(range[1]);
          if (from < 0 || end < 0) { aligned = false; break; }
          ranges[g] = [from, end];
          for (var n = from; n < end; n++) dynamic[n] = true;
        }
        if (!aligned) continue;

        var parts = slotParts(entry.value);
        var ascending = parts.indices.every(function (num, index) { return num === index + 1; });
        if (!ascending) continue;

        // 静态片段按顺序填进「不属于任何捕获组」的节点。
        // 空片段（译文以槽位开头/结尾时常见）不占节点，按非空片段数对齐。
        var pieces = [];
        for (var q = 0; q < parts.parts.length; q++) if (parts.parts[q] !== "") pieces.push(parts.parts[q]);
        var literal = 0;
        var ok = true;
        var assignments = [];
        for (var s = 0; s < texts.length; s++) {
          if (dynamic[s]) continue;
          if (literal >= pieces.length) { ok = false; break; }
          assignments.push([texts[s], pieces[literal++]]);
        }
        if (!ok || literal !== pieces.length) continue;
        for (var a = 0; a < assignments.length; a++) assignments[a][0].nodeValue = assignments[a][1];
        // 译文没用到的捕获组——典型是英文复数后缀 ""/"s"——要清空，
        // 否则中文句尾会多挂一个 "s"（「3 个片段s」）。用了但捕获值就是 "s" 的同样清空。
        var used = Object.create(null);
        for (var u = 0; u < parts.indices.length; u++) used[parts.indices[u]] = 1;
        for (var g2 = 1; g2 < ranges.length; g2++) {
          if (!ranges[g2]) continue;
          if (used[g2] && match[g2] !== "s") continue;
          for (var n2 = ranges[g2][0]; n2 < ranges[g2][1]; n2++) texts[n2].nodeValue = "";
        }
        return true;
      }
    }
    return false;
  }

  /* ---------- 遍历 ---------- */

  function walk(node) {
    if (!node) return;
    if (node.nodeType === 3) {
      translateTextNode(node);
      return;
    }
    if (node.nodeType !== 1) return;
    var tag = node.tagName;
    if (tag === "SCRIPT" || tag === "STYLE") return;
    // 代码块里的东西不翻：`claude mcp add …`、ABC 乐谱、JSON 片段都是给人抄的。
    if (tag === "PRE" || tag === "CODE" || tag === "KBD" || tag === "SAMP") return;
    // 日志、报错原文、用户自己写的内容都标了 data-i18n-skip：那是数据，不是界面文案
    if (node.hasAttribute && node.hasAttribute("data-i18n-skip")) return;
    if (node.classList && node.classList.contains("i18n-report")) return;

    for (var i = 0; i < ATTRS.length; i++) {
      var name = ATTRS[i];
      if (!node.getAttribute) continue;
      var value = node.getAttribute(name);
      if (!value) continue;
      var hit = translate(value);
      if (hit !== null && hit !== value) node.setAttribute(name, hit);
    }

    // 先把「整句被内联元素切断」和「计数插值拆成多节」的两种情况补上，
    // 再逐节兜底（已经译好的节点在 translate() 里不会再命中）。
    // 两种语言都要走这两步：英文模式里中文句子同样可能被 <a>/<b> 或计数拆开。
    if (!applyTemplate(node)) applyRun(node);

    var children = node.childNodes;
    for (var j = 0; j < children.length; j++) walk(children[j]);
  }

  /* ---------- 调试：?i18n=report 列出还没译到的文字 ---------- */

  var reportMode = /[?&]i18n=report\b/.test(location.search);
  var missing = Object.create(null);
  var missingCount = 0;
  var reportTimer = null;

  // 允许保留的英文：产品名、技术缩写、单位、键位。
  var KEEP = /^(audream|ace|step|mini|max|minimax|music|yue2|stable|audio|audiocpp|cp|cpp|hugging|face|modelscope|hf|api|mcp|json|http|https|url|uri|wav|mp3|flac|ogg|midi|svg|png|jpg|jpeg|cuda|cpu|gpu|vram|ram|cfg|lufs|db|hz|khz|fps|bpm|asr|tts|llm|id|pid|gb|mb|kb|tb|ms|s|px|pt|and|or|of|the|a|b|c|d|x|nu|cbr|vbr|lo|hi|in|out|up|down|on|off|auto|lr|mono|stereo|left|right|mid|utc|iso|utf|vsco|cc0|fa|ai|ui|ux|chatgpt|openai|claude|cursor|code|elevenlabs|fal|localai|whisper|ffmpeg|python|windows|macos|linux|desktop|mkl|avx|avx2|sse|fp16|fp32|bf16|q4|q5|q8|f16|f32|int8|gguf|ggml|safetensors|onnx|torch|numpy|node|npm|pnpm|react|vite|tauri|edge|chrome|safari|firefox|espeak|htdemucs|roformer|yue|fish|moss|qwen|index|omnivoice|drama|vae|lm|abc|sft|lrc|stem|stems|part|preset|token|api-key|x|ok|cancel|okay|ctrl|cmd|enter|esc|tab|shift|alt|del|ins|home|end|pgup|pgdn|space|backspace|nvidia|geforce|rtx|gtx|ti|amd|radeon|intel|arc|meta|run|run-2|it|is|as|to|for|with|by)$/i;

  function rememberMiss(text) {
    var core = norm(text);
    if (core.length < 2 || core.length > 140) return;
    // 日志、堆栈、命令输出本来就不该翻；报告里把它们排除，免得淹掉真正的漏译。
    if (/phase=|file:\/\/|ModelError|\bat async\b|node_modules|^\s*at /.test(core)) return;
    if (mode === "zh") {
      var words = core.split(/[^A-Za-z]+/).filter(Boolean);
      if (!words.length) return;
      var allKept = words.every(function (w) { return KEEP.test(w) || /^[A-Z0-9]{1,4}$/.test(w); });
      if (allKept) return;
    }
    if (missing[core]) return;
    if (missingCount > 400) return;
    missing[core] = 1;
    missingCount += 1;
    scheduleReport();
  }

  function scheduleReport() {
    if (!reportMode || reportTimer) return;
    reportTimer = setTimeout(function () {
      reportTimer = null;
      drawReport();
    }, 1200);
  }

  function drawReport() {
    var keys = Object.keys(missing).sort(function (a, b) { return b.length - a.length; });
    var box = document.getElementById("i18n-report");
    if (!box) {
      box = document.createElement("div");
      box.id = "i18n-report";
      box.className = "i18n-report";
      box.style.cssText = [
        "position:fixed", "left:8px", "bottom:8px", "z-index:2147483647",
        "max-width:min(720px,92vw)", "max-height:46vh", "overflow:auto",
        "background:rgba(255,255,255,.97)", "color:#b4001e", "border:2px solid #b4001e",
        "border-radius:8px", "padding:8px 10px", "font:12px/1.45 ui-monospace,Consolas,monospace",
        "box-shadow:0 10px 30px rgba(0,0,0,.18)", "white-space:pre-wrap"
      ].join(";");
      document.body.appendChild(box);
    }
    var head = "未译 " + keys.length + " 条（最长 40 条）：\n";
    box.textContent = head + keys.slice(0, 40).join("\n");
  }

  /* ---------- 启动 ---------- */

  // 窗口标题 = 应用名 + 正在跑的版本号，例如 "Audream 0.6.4"。
  // 版本从服务端 health 取，不会和实际运行的程序对不上。
  var version = null;

  function pageTitle() {
    return version ? "Audream " + version : "Audream";
  }

  function apply() {
    if (applying || !dictionary) return;
    applying = true;
    try {
      if (reportMode) {
        // 报告模式下先看当前有没有漏译，再决定要不要重绘
        collectMissing(document.body);
      }
      walk(document.body);
      var wanted = pageTitle();
      if (document.title !== wanted) document.title = wanted;
      var langTag = mode === "en" ? "en" : "zh-CN";
      if (document.documentElement.lang !== langTag) document.documentElement.lang = langTag;
    } finally {
      applying = false;
    }
  }

  function collectMissing(root) {
    if (!root) return;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var node;
    while ((node = walker.nextNode())) {
      var holder = node.parentElement;
      if (holder && holder.closest && holder.closest(".i18n-report")) continue;
      if (holder && holder.closest && holder.closest("[data-i18n-skip]")) continue;
      if (holder && (holder.tagName === "SCRIPT" || holder.tagName === "STYLE")) continue;
      var raw = node.nodeValue;
      if (!raw || !looksTranslatable(raw)) continue;
      var core = norm(raw);
      if (translate(core)) continue;
      rememberMiss(core);
    }
  }

  function boot() {
    var observer = new MutationObserver(function () {
      if (applying) return;
      window.requestAnimationFrame(apply);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    apply();
    fetch("/api/health", { cache: "no-store" })
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (health) {
        if (health && typeof health.version === "string" && health.version) {
          version = health.version;
          apply();
        }
      })
      .catch(function () {
        /* 离线时 "Audream" 也是对的标题 */
      });
  }

  // 界面语言：设置里选过的以它为准；一次都没选过（全新安装）就跟系统走，
  // 和 ui-prefs.ts 的 systemLang() 同一套规则：中文系统 → 中文，其余 → 英文。
  var lang = "zh";
  try {
    var prefs = JSON.parse(localStorage.getItem("audream.ui-prefs") || "null");
    if (prefs && typeof prefs.lang === "string") {
      lang = prefs.lang === "en" ? "en" : "zh";
    } else {
      var tags = (navigator.languages || []).concat([navigator.language || ""]);
      var chinese = tags.some(function (tag) {
        return /^zh(-|_|$)/i.test(String(tag || ""));
      });
      lang = chinese ? "zh" : "en";
    }
  } catch (error) {
    /* 存储读不出来，默认语言仍然是对的 */
  }
  mode = lang;

  fetch(CATALOGS[mode], { cache: "no-store" })
    .then(function (response) {
      if (!response.ok) throw new Error("dictionary missing");
      return response.json();
    })
    .then(function (map) {
      dictionary = map;
      compilePatterns(map);
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", boot);
      } else {
        boot();
      }
    })
    .catch(function (error) {
      console.warn("i18n: dictionary not loaded", error);
    });
})();
