# 《缺氧》游戏 MOD 安装说明

**Lila ONI MCP** 是游戏内 MOD。它读取游戏状态并接收助手请求；要使用完整 AI 助手，还需安装[《缺氧》AI 助手插件](../README.md)并运行平台。MOD 与 npm 插件分别安装和更新。

MOD 0.37.0 可识别 Duplicant Stat Selector、Cluster Generation Manager 与 No Manual Delivery。三个模组都可选，助手按当前 DLC 下实际启用并加载的模组开放功能。更新助手插件和本 MOD 后重启游戏。操作入口与限制见[可选模组](../doc/README.md#可选模组)。

MOD 0.36.0 增加牧场环境查询。可查看房间冷热点、动物体温与舒适状态、鱼的池区、作物停长原因。助手还能区分读档后已推进的模拟时间与现实等待时间，并保留仿生复制人的多日班表。查询不会自行推进游戏。

继续支持检查完工图层、旋转朝向、运输轨道温度、自动化信号、门状态、油井压力和已发现的间歇泉。经授权可设置洗手方向、信号开关和轨道测温。沙盒可按朝向建造和露出指定泉。火箭控制站只能放进舱内。

在助手网页的「文档库」预览[随包攻略和图纸](../server/config/agents/game_helper/oni_library/README.md)，复制 JSON 后在游戏中导入。设备阈值、配方、液体分层、预充和外接管线按图纸说明另行完成。单次结构预检不能替代运行检验。

MOD 在 `oni_query` 的 `blueprint` 结果中提供按建筑朝向旋转的 `ports` 数组，包含介质、方向和相对锚点偏移，也涵盖过滤器等建筑的第二输入或输出端口。
`layers` 查询对建筑额外返回 `complete`，可区分已完工和施工中的建筑。同一管桥可能只在两个端口格登记，回读时要检查两端的实例号。

`device_settings` 可查询 WashBasin 与 WashSink 当前洗手方向，`device_setting` 可将其设为游戏原生的 `Any`、`Left` 或 `Right`。每次仅能提交这一项，MOD 会用原生设置器写入并回读确认。

环境、液体管道、气体管道和运输轨道的温度探头均支持以 K 为单位的 `thresholdKelvin` 和开关方向 `activateAboveThreshold`。设置前先读设备的原生上下限，摄氏数值加 273.15 再提交。

## 安装发布包

请从插件发布者处取得与当前游戏版本兼容的 `Lila.OniMcp.zip`。

1. 正常保存并退出《缺氧》。
2. 在文件资源管理器地址栏输入 `%USERPROFILE%\Documents\Klei\OxygenNotIncluded\mods\Local`。如果你的「文档」文件夹位于其他位置，请进入该文档文件夹下同名的 `Klei\OxygenNotIncluded\mods\Local` 路径；没有 `Local` 文件夹时可自行新建。
3. 在 `Local` 下新建 `Lila.OniMcp` 文件夹，把 `Lila.OniMcp.zip` 解压到这个文件夹。确认最终目录为 `Local\Lila.OniMcp\`，且其中直接包含 `Lila.OniMcp.dll`、`mod.yaml` 和 `mod_info.yaml`，不要多套一层同名文件夹。
4. 启动游戏，在「模组」中启用 **Lila ONI MCP**，按游戏提示重新启动。
5. 重新进入游戏后，确认模组列表中仍为启用状态。使用 AI 助手时再打开平台的[缺氧助手页面](http://127.0.0.1:3100/html/oni_helper.html)连接游戏。

## 更新与卸载

更新时先退出游戏，再将新发布包解压并覆盖旧的 `Lila.OniMcp` 文件夹。若曾手动改过 MOD 文件，请先备份整个旧文件夹。启动游戏后检查模组仍已启用，并按提示重启。

卸载时先在游戏「模组」中禁用 **Lila ONI MCP**，退出游戏，再从 `mods\Local` 移除 `Lila.OniMcp` 文件夹。此操作只移除 MOD 文件，不要删除游戏存档或平台数据目录。

## 使用须知

- MOD 在本机游戏进程内运行。不要将它提供的本机控制令牌交给他人或发送给模型，也不要把本机服务端口转发到公网。
- 游戏操作仍受助手模式和每次任务授权限制。MOD 可连接不代表助手获准执行游戏操作；涉及施工或设置变更时，先检查任务内容和授权，再在游戏中核对执行结果。
- 游戏版本更新后若 MOD 无法载入，请暂时在模组管理中禁用它，等待兼容的发布包。不要在游戏运行时替换 MOD 文件。

日常使用与蓝图说明见[新用户手册](../doc/README.md)。
