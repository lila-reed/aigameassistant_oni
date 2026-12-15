# 《缺氧》AI 助手插件

本插件将《缺氧》游戏接入 AI Game Assistant，提供游戏内通讯、助手页面、训练与知识维护功能。使用前请安装 AI Game Assistant 平台并单独安装游戏 MOD。玩家使用说明见[新用户手册](doc/README.md)和[MOD 安装说明](mod/README.md)。

## 安装或更新插件

从发布者处取得 npm 安装包 `aigameassistant-oni-1.0.0.tgz`。在 AI Game Assistant 平台目录打开终端，将以下命令中的路径换成实际下载位置后执行。

```powershell
npm install "C:\Users\你的用户名\Downloads\aigameassistant-oni-1.0.0.tgz"
```

在平台的 `server/config/main.json` 中保留现有设置，将插件包名加入 `plugins` 数组。

```json
{
  "plugins": ["aigameassistant-oni"]
}
```

保存后重启平台。插件更新时安装新包并重启即可。玩家的文档、知识和游戏存档不会随 npm 包更新而覆盖。

## 停用

若只想停用助手插件，在平台 `server/config/main.json` 的 `disabledPlugins` 数组中加入 `oni_helper`，保存并重启平台。若也要停用游戏内 MOD，请在游戏模组管理中关闭 **Lila ONI MCP**，按提示重启游戏。两者分别控制平台助手和游戏连接。

## 玩家资料与迁移

运行时文档与共享知识保存在平台 `DATA_ROOT/oni_helper/library/`，不会写入插件源码或安装包。`DATA_ROOT` 使用平台的数据目录，默认为平台目录中的 `.bin/`。若平台管理员改过数据目录，请使用当前实际位置。

从旧版自建资料迁移时，先备份相关资料并停止平台。在新数据目录下创建空的 `oni_helper/library/`，将旧版 `server/config/agents/game_helper/oni_library/` 中的 `index.json`、`documents/`、`practice/` 和 `foundation/` 四项复制进去，再启动平台。不要把它们复制到插件安装目录。插件自带的 `guide.md` 和蓝图样例仍由插件提供，不需要迁移。

### 安全与隐私

- 只连接你信任的模型服务。你提交的提问和为回答所需的游戏资料会发送给所选服务商。
- 助手的可操作范围由当前模式和本次授权决定。普通只读咨询不会下达游戏操作；训练中的工程实践可能获得本轮操作权限。查看回执并核对游戏内结果。
- 普通知识文档只有在玩家查看完整草稿并明确确认后才会发布。评价、任务验收或助手自行声称完成都不会代替发布确认。
- 不要在聊天或共享知识中发送密码、访问令牌、私人存档信息等敏感内容。不要把本机 MOD 控制令牌转发给其他人。

## 文档

[新用户手册](doc/README.md) · [MOD 安装说明](mod/README.md) · [文档库维护说明](server/config/agents/game_helper/oni_library/README.md)
