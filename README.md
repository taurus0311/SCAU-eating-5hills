# 华农食堂 · 微信小程序版（菜单浏览工具）

把 GitHub `YueTsai2007/HuaNongCanteen`（Android 原生客户端）的功能重写为**原生微信小程序**。定位是**菜单浏览工具**：去食堂前先看看各食堂有什么吃的，把想吃的存进清单，到了食堂照着吃——不做在线下单和交易。

## 功能范围

- 首页 6 个食堂入口（荷园/芷园/莘园/西园/稻香园/绿榕园）
- 店铺列表、菜品分类浏览
- **菜品搜索**：首页顶部搜菜名，先列出有命中的食堂，点进去挑菜，直达定位
- **想吃清单**（tab）：浏览时点 ＋ 存入想吃的菜，到食堂照着找，吃完打勾、一键清掉吃过的
- **点赞/点踩**：店铺页可给每家店、每道菜点赞或点踩（每人每天一票、可改可撤）；身份由微信云开发 OPENID 识别，无需登录；汇总数据每日刷新一次
- **饮食统计**：清单打勾后记入「统计」页
- **纠错上报**：店铺页可提交价格、上新、下架、倒闭等信息，云函数按 OPENID 限流后写入待审记录
- **菜单热更新**：启动后后台检查云端菜单版本，高于当前版本且校验通过才替换；失败时继续使用内置菜单
- **菜单数据包内置**：菜单随小程序版本分发，所有用户打开即可浏览；数据仅存本机，无需登录、无需服务器

## 更新菜单流程（维护者）

1. 小程序里录入/修改好店铺和菜品；
2. 在「我的 → 关于」连点 5 次版本号，出现「维护工具」后点「生成菜单数据包」，内容自动复制到剪贴板；
3. 粘贴替换 `data/seed.js` 里的 `shops` / `dishes`（导出内容里的 `version` 已自动 +1）；
4. 重新上传发布小程序版本，审核通过后大家即可看到新菜单。

若不想等审核，可用云端热更新：

1. 运行 `node scripts/build-cloud-menu.js`，生成 `dist-cloud/manifest.json` 和 `dist-cloud/menu-v<N>.json`；
2. 在云开发控制台创建集合 `menu_hot`，写入文档 `current`：`{ version, updatedAt, menu }`，其中 `menu` 为 `menu-v<N>.json` 的内容；
3. 部署云函数 `cloudfunctions/menu`。小程序启动后会调用 `menu.manifest`，仅当云端 `version` 高于当前生效版本时再拉完整菜单。
4. 「我的 → 检查更新」可手动再查一次。若之后发布的小程序内置 `data/seed.js` 版本不低于云端版本，内置菜单会重新生效。

纠错上报需创建集合 `menu_feedback`、`menu_feedback_rate`，并部署 `cloudfunctions/feedback`。身份只取微信 OPENID，每人每天最多 10 条，两次提交间隔 20 秒。

注意：菜品/店铺**图片不随数据包分发**（体积原因），用户端显示占位图。本机新增的店铺和菜品会在菜单数据包升级时保留。它们从 1000000 起编号，与官方编号分开；导出数据包时会自动换成接在官方编号后面的号码。本机新增的菜品可在店铺页删除，官方菜品不能删。内置菜单随小程序版本加载，本地存储只保留想吃清单、统计和用户自定义增量；旧版整包菜单数据会在首次打开时自动迁移。云端热更新菜单单独存在 `hc_remote_menu`，不会和用户清单写在一起。

## 目录结构

```
.（仓库根目录，导入开发者工具时选这里）
├── app.js / app.json / app.wxss     入口与全局配置
├── config.js                        配置（云开发环境、备用 API 地址、版本号）
├── data/
│   └── seed.js     菜单数据包（随版本发布，维护者更新菜单改这里）
├── cloudfunctions/
│   ├── likes/      点赞/点踩云函数（每日一票，身份取 OPENID）
│   ├── feedback/   菜单纠错上报（OPENID 限流）
│   └── menu/       云端热更新菜单清单与正文
├── components/     菜品行 / 店铺卡片 / 底部抽屉
├── custom-tab-bar/ 自定义底部导航
├── images/food/    分类默认插画
├── project.config.json              开发者工具项目配置
├── scripts/
│   ├── validate.js 菜单结构与关键逻辑校验（npm test）
│   └── build-cloud-menu.js 生成云端热更新 manifest / menu-vN.json
├── utils/
│   ├── store.js    本地数据层（内置菜单驻留内存，本机只存清单/自定义增量）
│   ├── likes.js    点赞/点踩客户端
│   ├── search.js   菜品搜索
│   ├── tween.js    统计数字插值
│   ├── windowing.js 搜索长列表分段窗口
│   ├── highlight.js 搜索关键字分段高亮
│   ├── recent.js   最近搜索
│   ├── stats.js    饮食统计聚合（时段筛选、趋势、分布、排行、预算）
│   ├── prefs.js    本机收藏 / 拉黑 / 备注 / 随机筛选 / 预算
│   ├── filters.js  价格、快捷标签与条件随机
│   ├── share.js    约饭分享标题与深链
│   ├── feedback.js 菜单纠错上报客户端
│   ├── layout.js   断点、胶囊避让、玻璃降级与窗口尺寸
│   ├── menuSync.js 云端菜单版本检查与热更新
│   ├── menuSchema.js 菜单数据包校验
│   ├── food-image.js / shop-image.js  分类默认图
│   ├── sync.js     云同步（保留备用，纯本地版不会触发）
│   ├── api.js      云端 API 客户端（保留备用）
│   ├── images.js   云端图片下载缓存（保留备用）
│   └── format.js   金额（整数分）与日期格式化
└── pages/
    ├── halls/    食堂入口（tab）：左侧食堂栏 + 右侧店铺卡片
    ├── search/   菜品搜索
    ├── shop/     菜品浏览 / 存入清单 / 添加菜品
    ├── cart/     想吃清单（tab）：打勾已吃、清理
    ├── stats/    饮食统计（tab）
    ├── shops/    店铺列表（备用页，当前无入口）
    └── profile/  我的（tab）：菜单数据包导出、版本信息、作者点赞
```

## 本地开发（无需 AppID）

1. 安装[微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)（稳定版）。
2. 「导入项目」→ 选择**仓库根目录** → AppID 选「测试号」。
3. 编译即可预览。
4. 如需跑校验：`npm test`（Node.js，不依赖微信开发者工具）。

`project.config.json` 里 `urlCheck` 已打开。点赞走云函数，不依赖 request 合法域名。`config.js` 里的 Cloudflare Worker 地址仅作备用，国内真机通常不可达。

## 发布上线（个人主体 · 免费）

1. 在 mp.weixin.qq.com 注册小程序（个人主体免费），拿到 AppID 并完成**小程序备案**（平台内操作，约 1-3 周）。
2. 把 AppID 填入 `project.config.json` 的 `appid` 字段。
3. 类目建议选「工具-效率」或「生活服务」，介绍写「食堂菜单浏览与想吃清单工具」（不做交易，无需经营资质）。
4. 开发者工具「上传」→ 后台设为体验版 → 真机验收（菜单浏览、存清单）。
5. 提交审核发布。

## 与 Android 端的关系

- 本小程序已改为**纯本地版**（无账号、无云同步）；Android 端的点单/云同步功能不受影响。
- 代码里保留了 `utils/api.js` / `sync.js` / `images.js` 备用：以后若要升级为云同步（微信云开发或自建后端），可直接复用。
- 金额一律整数「分」；清单键规则：`dishId:note`，不同备注分行。

## License

[MIT](LICENSE)
