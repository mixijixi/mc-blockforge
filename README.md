# 方块工坊 · BlockForge Studio

方块工坊是一款在本机运行的 Minecraft Java 版 3D 蓝图编辑器。把 `.litematic` 投影拖进浏览器，就能逐层查看结构、批量替换方块、统计生存模式需要准备的材料，再把修改后的蓝图导回游戏。

![方块工坊中的红石粘液活塞门，左侧是方块图鉴，右侧显示平滑石的属性和替换建议](docs/studio.png)

## 快速启动

需要 **Node.js 22 或更高版本**，以及支持 **WebGL 2** 的浏览器。网页版无需安装第三方 npm 依赖。

```sh
git clone https://github.com/mixijixi/mc-blockforge.git
cd mc-blockforge
npm start
```

打开 [http://127.0.0.1:3567](http://127.0.0.1:3567)。如果端口已被占用，请使用终端显示的地址。Windows 用户也可以双击根目录的 `启动方块工坊-MC.bat`。

方块工坊会尝试从本机的 Minecraft Java 版客户端读取模型和贴图。若材质缺失，可点击顶部的「材质源」或版本号，选择自己的客户端 `.jar` 或资源包 `.zip`。仓库不附带游戏客户端或资源包。

## 试着改造一扇活塞门

1. 把 [红石粘液活塞门示例](samples/redstone-piston-door.litematic) 拖进画布，或点击「导入投影」选择文件。示例包含 **141 个方块，共 18 种材料**。
2. 拖动鼠标旋转视角，用滚轮缩放。拖动底部的「Y 切片」，逐层查看红石线、中继器和活塞的位置。
3. 在右侧「蓝图用料」中选中平滑石，查看「红石等价」建议，试着把 32 块平滑石换成圆石。按 `Ctrl+Z` 可撤销。
4. 打开「材料清单」核对用量，点击「复制 Markdown」带走备料表。
5. 点击「导出 .litematic」将结果存入本地蓝图库。按住 `Shift` 点击可另存为文件。

红石替换建议依据方块的充能、推动等属性给出。涉及复杂时序的装置，建议在游戏里的测试世界验证。

## 还能做什么

| 场景 | 操作 |
| --- | --- |
| 改造建筑 | 旋转、镜像、按高度裁切，清理脚手架等辅助方块，或掏空内部节省材料。 |
| 检查投影 | 用不同颜色高亮多种方块，定位实体，查看容器物品和告示牌内容。 |
| 制作像素画 | 在「改造与像素」中打开图片，调整尺寸、调色板和抖动强度，生成竖直墙画或平铺地图画。 |
| 准备生存物资 | 查看方块数量、组数和潜影盒用量，在「生存工具」中换算主世界与下界坐标。 |
| 用命令搭建 | 点击顶部的「/fill」预览并导出 `.mcfunction`，可将相邻的同状态方块合并为 `/fill` 指令。 |

## 本地数据与开发

「保存」将可继续编辑的蓝图写入 `data/blueprints.json`，导出的投影默认放在 `蓝图库/`。这两个目录都由 Git 忽略，迁移电脑时请单独备份。

- `public/` 包含浏览器界面、WebGL 2 渲染器、投影编辑和像素画模块。
- `src/` 包含本地服务、蓝图存储、资源解析和 NBT 读写。
- `desktop/` 和 `scripts/` 包含 Electron 桌面入口和 Windows 便携版打包脚本。

运行 `npm test` 执行测试。部分用例需要本机资源，可通过 `MINECRAFT_JAR` 指定客户端文件、`ENTITY_WEBGL_BROWSER` 指定 Chromium 系浏览器可执行文件。只有准备好对应的整套回归投影时，才需要设置 `BLOCKFORGE_TEST_SCHEMATICS`。

如需构建 Windows x64 便携版，请先准备 Electron 运行时及 electron-builder 缓存中的 `rcedit-x64.exe` 和 `7za.exe`，再运行 `npm run build:portable`。也可以用 `PORTABLE_ELECTRON_DIST` 指向已解压的 Electron 运行时。具体目录见[打包脚本](scripts/build-portable.mjs)。

---

本项目由社区独立开发，与 Mojang Studios 或 Microsoft 无隶属关系，未获其官方认可。
