# 选股王（news-radar）

端侧直连公开行情源的选股 / 盯盘工具，**无自建后端**。一个代码库，三种交付形态：

| 形态 | 位置 | 状态 |
| --- | --- | --- |
| Windows 桌面版（exe） | 仓库根 | ✅ 可构建，`npm run build` 出安装包 + 绿色版 |
| npm 数据引擎 + CLI | `packages/engine/` | ✅ 可安装、可运行，零运行时依赖 |
| 公开安卓版（React Native） | `apps/mobile/` | ✅ APK 已构建，见 GitHub Releases；构建需 JDK 17 + Android SDK 37 |

- Electron 45.4.1 / electron-builder 26.18.0 / Node 22+
- 代码表 25247 条（A 股 / 港股 / 美股 / 基金 / 指数 / 期货，含拼音首字母搜索）
- 数据源：腾讯 `qt.gtimg.cn`、新浪 `hq.sinajs.cn`、金十 / 同花顺 / 东财 / 新浪快讯、腾讯板块字典 + 同花顺、东财涨停池 / 龙虎榜
- 缺失数据一律显示 `—` / `null`，**不写 0 兜底、不编造数据**

---

## 一、快速开始

```bash
npm install
npm start            # 启动桌面版
npm run build        # 出 dist/选股王桌面版-<version>-setup.exe 与 -portable.exe
npm run build:dir    # 只出免安装目录
```

桌面版首次运行会创建 `%APPDATA%\news-radar-desktop\config.json`。

npm 引擎与 CLI：

```bash
cd packages/engine
npm test                      # 离线自测（不联网、不碰 Key）
npx news-radar quotes sh600000 sz000001
npx news-radar feed --limit 10
npx news-radar sector concept --limit 20
npx news-radar hotpool
npx news-radar codes 浦发银行   # 也支持 pfyh / 600000
```

安卓版见 `apps/mobile/README.md`。

---

## 二、功能清单

### 行情与浮窗

**从题材涨幅选股（Windows 1.5.1）**

1. 浮窗上方两格显示当前范围内有有效涨幅的前两名。点「题材排行」表头的「常用」可切换到「全部」，右侧表头可切换成分股数和领涨股。浮窗与选股台记住常用和全部的选择。点击题材直接打开对应名单。
2. 常用板块默认选取申万一级行业、半导体和 8 个概念（机器人概念、人形机器人、人工智能、商业航天、固态电池、低空经济、新能源车、创新药）。全部排行保留原有二级行业和概念，并加入一级行业。两种范围都能搜索完整行业与概念目录。地区、风格和「我的关注」在选股台的范围菜单里。
3. 右侧默认显示全部匹配到代码的成分股。「强势优先」先排列满足条件的股票，其次是上涨且跑赢板块的普通候选，再显示其余股票。同组按涨幅、成交额降序。点表头按单一指标排序，点「恢复强势优先」回到默认顺序。
4. 「只看强势」默认要求有成交、有卖一报价、非 ST、当日上涨且涨幅超过板块、量比 ≥ 1.2、成交额 ≥ 0.5 亿元、从当日最高价回落 ≤ 2%。后三项可用「调整条件」修改并保存在本机。「更多筛选」可按上市板块、最高价位、涨幅区间缩小范围。超板块的单位为百分点，等于个股涨幅减板块涨幅。
5. 点击股票名复制代码，点行末「＋」加入自选并勾选。新票排在自选原始顺序最前面，原有排序和行数限制仍然有效。浮窗的「＋」打开管理自选。选股台有焦点且窗口重叠时，浮窗暂时让出置顶位置。

**数据范围与时间**

- 行业、概念按腾讯板块编号分别读取涨幅和成分股。煤炭、军工、半导体、机器人可用「相关板块」切换口径，每个入口保留独立的名单。行业按申万层级标注，概念可能重叠。鼠标停在名称、涨幅和名单说明上可核对板块编号、行情或抓取时间、名单来源。
- 申万一级行业批量拉取各自的板块快照。三级行业选中时再取。部分板块只有昨收占位，缺少有效当日高低点，即使时间更新也显示「—」。过期、无效报价不参与涨幅排名、涨跌分布和相对强弱筛选。只有领涨股时停用相对筛选。
- 选股台先显示名单，按每批最多 40 只补充报价。板块领涨股和同花顺快照中涨幅靠前的成员优先请求。筛选只使用个股行情源返回的数据。加载中排名与涨跌分布可能变化，底部可核对有效行情覆盖。
- 自选默认每 2 秒请求一次，托盘中可调整。按电脑本地工作日 09:30–11:30、13:00–15:00，浮窗可见或选股台打开时约每分钟刷新板块。选股台被遮挡或最小化时继续刷新当前成分股，关闭选股台后停止成分股扫描。后台板块引擎每 5 分钟检查一次。盘外显示快照。榜单抓取时间是本机取数时间。行情源有延迟，各批次时间可能不同。交易中超过 5 分钟、缺字段或跨日的过期报价不能入选强势。未接入节假日历。
- 完整名单依赖腾讯板块数据配置或缓存。名单超过 24 小时且刷新失败时，标注日期并暂用 7 天内的缓存。如果只有部分名单或领涨股，会明确提示。行情和卖一均为快照，筛选条件没有收益保证，软件不执行下单。

| 功能 | 说明 |
| --- | --- |
| 置顶透明浮窗 | 无边框、可半透明，置顶显示自选行情；可拖到任务栏上方覆盖显示（靠 screen-saver 级置顶压住任务栏） |
| 自选股行情 | 腾讯优先、新浪补漏；现价 / 涨跌 / 涨幅 / 成交量 / 成交额 / 委比 / 均价 / 量比 / 五档 |
| 多市场 | sh / sz / bj / hk / us，代码表内置，名称 / 代码 / 拼音首字母搜索 |
| 显示列配置 | 10 个指标按需勾选，默认 名称 / 现价 / 涨幅 |
| 排序与展示范围 | 点表头按指标排序；设置几行就只显示前 N 行，单行不换行、不翻页；填 0 则按已选数量全部显示（超窗口高度可滚动） |
| 逐只显隐 | `visibleCodes` 白名单控制哪几只上浮窗（不再只是全显/全隐）；管理窗口的搜索结果里可直接点「显示」把已有自选放上浮窗 |
| 透明度 | 整窗 `setOpacity`，0.2–1，默认 0.9 |
| 任务栏行情条 | 贴屏幕上/下/左/右内侧，指数或自选，超宽无缝滚动 |
| 全局快捷键 | `Ctrl+Alt+F` 显隐浮窗 |
| 托盘菜单 | 显隐、刷新、透明度、任务栏条、开机自启、退出；单实例锁 |

### 数据面板

| 窗口 | 内容 |
| --- | --- |
| 快讯雷达 | 金十 / 同花顺 / 东财 / 新浪多源抓取、跨源事件去重、利好个股关联 |
| 题材排行 | 浮窗与选股台共用一份题材排行，点击题材筛选成分股。AI 汇总同步使用榜单领涨股 |
| 热点池 | 涨停池 / 炸板 / 跌停 / 龙虎榜 / 同花顺热榜，合并计数、市场情绪评分 |
| AI 汇总 | OpenAI 兼容接口，把快讯 / 板块 / 热点池打包成上下文生成摘要；**配置里的模型列表可见可点选** |

所有详情页都保留 AI 对话入口。接口失败显示中文错误；取不到的字段显示「—」。

### 主题

10 套内置配色：浅色 **蓝 / 青 / 绿 / 橙 / 玫瑰 / 粉 / 紫 / 靛蓝**，深色 **石墨 / 午夜蓝**。
桌面版在管理窗口切换，安卓版在「设置」页切换，选择持久化。

---

## 三、配置文件（v9）

路径：`%APPDATA%\news-radar-desktop\config.json`，可用 `NR_CONFIG_PATH` 覆盖。
写入是「临时文件 + rename」原子替换；文件损坏时备份为 `config.json.broken-<时间戳>` 并回退默认值。

```jsonc
{
  "version": 9,
  "codes": ["sh600000", "sz000001"],   // 自选代码键
  "visibleCodes": null,                 // null=全部可见；[]=全不选；数组=白名单
  "bounds": { "x": 1200, "y": 60, "width": 451, "height": 197 },
  "refreshMs": 2000,                    // 500–60000
  "startOnBoot": false,
  "hidden": false,
  "opacity": 0.9,                       // 0.2–1
  "columns": ["name", "price", "changePct"],
  "floatMaxRows": 5,                    // >0 = 只显示前 N 行（不翻页、不换行）；<=0 = 全部显示
  "floatPaging": "first",               // @deprecated 已取消翻页，仅兼容旧配置
  "floatPageInterval": 5,               // @deprecated 已取消自动翻页
  "sortKey": null,                      // null = 按自选顺序
  "sortDescending": true,
  "panelBg": { "r": 255, "g": 255, "b": 255, "a": 230 },
  "theme": "blue",                      // blue | teal | green | orange | rose | pink | purple | indigo | graphite | midnight
  "unicolor": false,
  "grid": false,
  "marketTag": false,
  "fontSize": 11,                       // 10–13
  "taskbar": {
    "enabled": false,
    "edge": "auto",                     // auto | top | bottom | left | right
    "source": "index",                  // index | watch
    "count": 5,
    "scroll": true,
    "width": 0,                         // 0 = 铺满可用区
    "displayId": null
  },
  "ai": {
    "baseUrl": "https://api.openai.com/v1",
    "model": "gpt-4o-mini",
    "temperature": 0.2,
    "timeoutMs": 300000,
    "auto": false
  }
}
```

> **API Key 不写在这里。** `config.json` 会通过 `config:get` 广播给所有窗口，所以 Key 只存在 `userData/secrets.json` 的 `AI_API_KEY`，可用 Electron `safeStorage` 加密。不要用环境变量或命令行传 Key。

---

## 四、npm 引擎（`packages/engine`）

`news-radar-engine` 是自包含的纯 JS 数据层，零运行时依赖，只用 Node 内置 `fetch` / `TextDecoder`：

```js
const engine = require('news-radar-engine');

const q = await engine.quotes.fetchQuotes(
  [{ key: 'sh600000', market: 'sh', code: '600000' }],
  { timeoutMs: 5000 },
);

const feed = engine.feed.createFeed({ cacheDir: '/tmp/my-cache' });
await feed.poll();
console.log(feed.list({ limit: 10 }).items);

const sector = engine.sector.create({ cacheDir: '/tmp/my-cache' });
await sector.poll();
console.log((await sector.list({ kind: 'concept', limit: 20 })).tab.rows);
```

模块清单：`feed` / `quotes` / `codetable` / `sector` / `hotpool` / `sentiment` / `billboard` / `theme` / `ai` / `http` / `storage`。

### 一份源码，三处使用

```
src/main/               唯一真相（桌面版引擎）
   │  node scripts/sync-engine.cjs
   ▼
packages/engine/lib/    生成物：32 个模块 + 11 个代码表 JSON
   ├── CLI（bin/cli.js）
   ├── Electron 桌面版（直接 require src/main）
   └── React Native 安卓版（require lib 子模块 + 注入存储后端）
```

改引擎逻辑请改 `src/main/`，再跑 `node scripts/sync-engine.cjs`。`lib/storage.js` 与 `lib/factories.js` 是手写的适配层，不在同步列表里。

### React Native 适配

RN 没有 `fs` / `path` / `Buffer`，`storage.setBackend()` 注入平台实现即可，业务代码不用改。安卓版用 AsyncStorage 做内存镜像（详见 `packages/engine/README.md`）。RN 的 `fetch` 走原生层，没有浏览器 CORS 限制——这是选 RN 而不是 WebView 的关键原因。

---

## 五、目录结构

```
src/
  main.js                 主进程：窗口、托盘、快捷键、刷新循环、IPC
  preload.js              白名单 contextBridge
  main/                   数据引擎 + 桌面外壳（config-store / feed / sector / hotpool / ai / quotes / codetable / taskbar / capture …）
  renderer/               浮窗、任务条、管理、快讯、题材排行、热点池、AI 六个界面
resources/codetable/      代码表数据源
packages/engine/          npm 数据引擎 + CLI（lib/ 为生成物）
apps/mobile/              公开安卓版（React Native，复用 packages/engine）
scripts/                  同步、图标、截图、像素校验、探针
docs/reports/             设计与验证报告
```

---

## 六、验证

```bash
node packages/engine/test/smoke.cjs   # 引擎离线自测 6/6
cd packages/engine && npm pack --dry-run
npm run probe                         # 行情探针
npm run probe:feed                    # 快讯探针
npm run probe:sectors                 # 板块探针
npm run capture                       # 桌面截图 + 断言，输出 _shots/
python scripts/flatten_shots.py       # 透明 PNG 压平
python scripts/analyze_shots.py       # 像素级校验（四角 alpha、白边、包围盒）
```

`npm run capture` 跑 6 个模式并写 `_shots/verify.json`，断言透明度、任务栏贴边坐标、行情条数。

浮窗几何回归（防止「窗口一直向右变宽」这类只在长时间运行后显形的问题）：

```bash
npm run verify              # 核心三项：宽度压力、生命周期扫查、二次启动
npm run verify:full         # 追加主题 / 管理窗口 / 粉色主题 / 功能冒烟
npm run verify:packaged     # 用 dist 里最新 portable 产物跑核心三项
node --test scripts/verify/*.test.cjs      # 成分股、筛选规则与行情回退离线测试
node scripts/verify/screener-check.cjs    # 联网选股台测试，NR_BOARD_FIXTURES 指向只含两个板块缓存文件的目录
npm run soak                # 30 分钟长时采样（SOAK_MINUTES=60 可改）
```

`verify` 系列不满足于瞬时快照：会交替注入内容高度、反复切主题/列数/显隐，
再自然刷新 20 秒，断言窗口宽高与位置全程不漂移；`soak` 每 15 秒记录几何尺寸、
渲染层 `innerWidth`、JS 堆和进程树内存，专门抓缓慢漂移与慢泄漏。
`app-smoke` 另外验证行情刷新、快讯/板块/热点池数据、任务栏条四边、托盘与快捷键配置。
结果写到 `_shots/<name>/result.json`。

> portable 版共用 `%TEMP%` 下的解包目录；如果在解包过程中被强杀，目录可能残缺，
> 表现为再次启动只留下启动器、界面不出来。删掉该临时目录再启动即可重新解包。

---

## 七、已知限制

1. 数据源都是第三方公共接口，可能限流或变更；接口不可用时显示错误态，不拿假数据充数。华尔街见闻快讯源目前抓取失败，已知问题，不影响其它源。
2. 板块资金流字段有缺失时，`tokenOk=false` / `fundMissing` 会在内部标记，排序仍可用但资金列显示「—」。
3. 任务栏条是**贴边仿真**（贴任务栏内侧的透明窗口），不是真嵌入：任务栏自动隐藏时不会跟着收起，可能被其它置顶窗口遮挡。真嵌入需要 Win32 `SetParent` + 原生依赖，本次未做。
4. 安卓 APK 构建需要 JDK 17 与 Android SDK（Platform/Build-Tools 35）；代码已就位，按本机环境配置后可构建出包。
5. 公开分发直连腾讯 / 新浪 / 东财等接口，用户量上来可能触发限流；商业用途请先确认各源使用条款，上架应用商店需要相应资质。

---

## License

Apache-2.0
