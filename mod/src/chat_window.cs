using System;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.UI;
using Label = UnityEngine.UI.Text;
using Button = UnityEngine.UI.Button;
using Image = UnityEngine.UI.Image;
using InputField = UnityEngine.UI.InputField;

namespace Lila.OniMcp
{
    /// <summary>使用游戏自身的屏幕栈和暂停菜单同级按钮，窗口内的按键不传给游戏工具。</summary>
    public sealed partial class ChatWindow : KScreen
    {
        /// <summary>右上角常驻按钮。</summary>
        private static Button launcher;
        /// <summary>当前打开的窗口。</summary>
        private static ChatWindow window;
        /// <summary>支持中文输入和动态字形。</summary>
        private static Font font;
        /// <summary>尚未发送的文字只保留到本次退出存档。</summary>
        private static string draft = "";
        // 参与设置改变时隔离暂不可用信道的未发文字。
        private static readonly string[] heldDrafts = new string[3];
        /// <summary>最近查看的会话版本。</summary>
        private static int seen;
        /// <summary>避免不兼容版本下反复创建控件。</summary>
        private static bool disabled;
        /// <summary>原生通知栏始终只保留一个 UI 对象。</summary>
        private static LocText statusLine;
        /// <summary>兼容性故障不得影响聊天窗口。</summary>
        private static bool hudFailed;
        /// <summary>操作记录分页，避免长局重绘大量对象。</summary>
        private const int PAGE_SIZE = 24;
        /// <summary>当前浏览的页，零表示最新。</summary>
        private int page;
        /// <summary>选中的侧栏页签。</summary>
        private bool operations;
        /// <summary>右侧规则与历史按钮。</summary>
        private Button watchTab, actionTab, trainingButton;
        /// <summary>按存档查看会话。最后三个选项只读，防止串发。</summary>
        private Button channelButton;
        /// <summary>通讯内容与设置、复盘分离，切换时保留输入，隐藏页面不消费未读提示。</summary>
        private RectTransform communication;
        private Button chatTab;
        private const int LAUNCH_HEIGHT = 28;
        private const int TAB_WIDTH = 85;
        private static readonly string[] Pages = { "chat", "events", "history", "blueprint" };
        private static readonly string[] Titles = { "通讯", "事件设置", "数据复盘", "构建蓝图" };
        private static int channelIndex;
        private static readonly string[] PLAYER_CHANNELS = { "player-ai", "player-dev", "group", "ai-dev", "dispatch", "all" };
        private static readonly string[] CHANNEL_LABELS = { "玩家 · 助手", "玩家 · 开发者", "三方群聊", "助手 · 开发者", "任务派发", "所有消息" };
        private static readonly int[] TRAINING_CHANNELS = { 0, 4 };
        private static readonly int[] ALL_CHANNELS = { 0, 1, 2, 3, 4, 5 };
        /// <summary>双人训练时只保留玩家助手和派发信道。</summary>
        internal static int[] VisibleChannelIndices(bool training, bool developerParticipation) =>
            training && !developerParticipation ? TRAINING_CHANNELS : ALL_CHANNELS;
        /// <summary>当前侧栏状态。</summary>
        private string currentTab => canvasMap != null ? (canvasMap.Mode == "range" ? "range" : "blueprint") : history.gameObject.activeSelf?"history":settings.gameObject.activeSelf?"events":operations ? "operations" : "watches";
        /// <summary>消息输入框。</summary>
        private InputField input;
        /// <summary>人工和自动化共用的发送按钮。</summary>
        private Button send;
        /// <summary>外部通信状况。</summary>
        private Label connection;
        /// <summary>消息条数。</summary>
        private Label count;
        /// <summary>消息和规则滚动区域。</summary>
        private ScrollRect messages, rules;
        /// <summary>缓存最近绘制的规则。</summary>
        private string previousRules;
        /// <summary>最近绘制的消息版本。</summary>
        private int revision = -1;
        /// <summary>面板颜色。</summary>
        private static readonly Color PANEL = new Color32(53, 53, 74, 255);
        /// <summary>窗口深色背景。</summary>
        private static readonly Color DARK = new Color32(35, 36, 52, 255);
        /// <summary>辅助说明文字。</summary>
        private static readonly Color MUTED = new Color32(198, 200, 224, 255);
        /// <summary>游戏风格主操作色。</summary>
        private static readonly Color ACCENT = new Color32(182, 58, 115, 255);
        /// <summary>与相邻管理菜单按钮协调的底色。</summary>
        private static readonly Color TOOLBAR = new Color32(130, 68, 97, 255);
        /// <summary>在线及游戏消息颜色。</summary>
        private static readonly Color GREEN = new Color32(134, 235, 210, 255);
        /// <summary>面板参考尺寸。</summary>
        private const int WIDTH = 820, HEIGHT = 540;

        /// <summary>使用父画布的布局单位，以左上角为原点。</summary>
        private static RectTransform Box(Transform parent, string name, float x, float y, float width, float height, Color? color = null)
        {
            var rect = (RectTransform)new GameObject(name, typeof(RectTransform)).transform;
            rect.SetParent(parent, false);
            rect.gameObject.layer = parent.gameObject.layer;
            rect.anchorMin = rect.anchorMax = rect.pivot = new Vector2(0, 1);
            rect.sizeDelta = new Vector2(width, height);
            rect.anchoredPosition = new Vector2(x, -y);
            if (color.HasValue) rect.gameObject.AddComponent<Image>().color = color.Value;
            return rect;
        }

        /// <summary>只显示纯文本，禁止游戏或外部消息注入富文本。</summary>
        private static Label TextAt(Transform parent, string text, int size, float x, float y, float width, float height, Color color, TextAnchor align = TextAnchor.MiddleLeft)
        {
            var label = Box(parent, "Text", x, y, width, height).gameObject.AddComponent<Label>();
            label.font = font;
            label.fontSize = size;
            label.supportRichText = false;
            label.alignment = align;
            label.raycastTarget = false;
            label.color = color;
            label.text = text;
            return label;
        }

        /// <summary>按钮使用实际 Unity 点击事件，禁用自动键盘导航。</summary>
        private static Button MakeButton(Transform parent, string text, int x, int y, int w, int h, Color color, UnityEngine.Events.UnityAction click)
        {
            var rect = Box(parent, "Lila." + text, x, y, w, h, color);
            var button = rect.gameObject.AddComponent<Button>();
            button.targetGraphic = rect.GetComponent<Image>();
            button.navigation = new Navigation { mode = Navigation.Mode.None };
            button.onClick.AddListener(click);
            TextAt(rect, text, 16, 0, 0, w, h, Color.white, TextAnchor.MiddleCenter);
            return button;
        }

        /// <summary>将按钮插到原生暂停菜单之前，不改动原来的三个控件。</summary>
        private static void Install()
        {
            var menu = ManagementMenu.Instance;
            if (menu == null || menu.PauseMenuButton == null) return;
            var anchor = menu.PauseMenuButton.transform;
            if (font == null) font = Font.CreateDynamicFontFromOSFont(new[] { "Microsoft YaHei", "SimHei", "Noto Sans CJK SC", "Arial" }, 18);
            launcher = MakeButton(anchor.parent, "Lila", 0, 0, 52, LAUNCH_HEIGHT, TOOLBAR, Open);
            launcher.transform.SetSiblingIndex(anchor.GetSiblingIndex());
            var layout = launcher.gameObject.AddComponent<LayoutElement>();
            layout.preferredWidth = layout.minWidth = 52;
            layout.preferredHeight = layout.minHeight = LAUNCH_HEIGHT;
            launcher.gameObject.AddComponent<ToolTip>().toolTip = "打开 Lila · 通讯、事件设置、数据复盘与构建蓝图";
            seen = Mod.Bridge.chat.Revision;
        }

        /// <summary>每次采样刷新连接状态和未读提醒。</summary>
        internal static void Tick()
        {
            if (disabled) return;
            try
            {
                UpdateHud();
                if (launcher == null) Install();
                if (window != null) window.Render();
                if (launcher != null)
                {
                    bool suggestion=(string)Mod.Bridge.attention.Offer?["state"]=="waiting";
                    launcher.image.color = suggestion || seen != Mod.Bridge.chat.Revision ? ACCENT : TOOLBAR;
                    launcher.GetComponentInChildren<Label>().text="Lila";
                }
            }
            catch (Exception error)
            {
                disabled = true;
                UnityEngine.Debug.LogWarning("[Lila.OniMcp] UI unavailable: " + error);
            }
        }

        /// <summary>复用通知栏预制体，避开游戏通知队列的合并、提示音和历史计数。</summary>
        private static void UpdateHud()
        {
            var screen = NotificationScreen.Instance;
            if (hudFailed || screen == null || screen.LabelsFolder == null) return;
            try
            {
                if (statusLine == null)
                {
                    var row = Util.KInstantiateUI<HierarchyReferences>(screen.LabelPrefab, screen.LabelsFolder);
                    row.GetReference<Button>("DismissButton").gameObject.SetActive(false);
                    row.GetReference<Button>("MainButton").onClick.AddListener(() => { Open(); window?.ShowPage("operations"); });
                    row.GetReference<KImage>("Icon").sprite = screen.icon_message;
                    statusLine = row.GetReference<LocText>("Text");
                    row.transform.SetAsFirstSibling();
                    row.GetReference<NotificationAnimator>("Animator").Begin();
                    row.gameObject.SetActive(true);
                }
                string status = Mod.Bridge.activity.Status(Mod.Bridge.Recent || Mod.Bridge.events.Connected);
                if ((string)Mod.Bridge.attention.Offer?["state"]=="waiting") status="AI助理 · 有建议待确认，点击查看";
                if (statusLine.text != status) statusLine.text = status;
            }
            catch (Exception e)
            {
                hudFailed = true;
                UnityEngine.Debug.LogWarning("[Lila.OniMcp] HUD unavailable: " + e);
            }
        }

        /// <summary>在原生覆盖层显示，遮挡下方世界点击，关闭时清理整个屏幕。</summary>
        private static void Open()
        {
            if (window != null || GameScreenManager.Instance == null) return;
            var parent = GameScreenManager.Instance.ssOverlayCanvas.transform;
            var shade = Box(parent, "Lila.OniMcp.Chat", 0, 0, 0, 0, new Color(0.03f, 0.03f, 0.09f, 0.57f));
            shade.anchorMin = Vector2.zero;
            shade.anchorMax = Vector2.one;
            try
            {
                window = shade.gameObject.AddComponent<ChatWindow>();
                window.Build(shade);
                window.Activate();
                window.ShowPage("events");
            }
            catch (Exception error)
            {
                UnityEngine.Debug.LogWarning("[Lila.OniMcp] Open chat failed: " + error);
                Destroy(shade.gameObject);
                window = null;
            }
        }

        /// <summary>创建可滚动列表。每条记录独立排版，避免超长历史超过单个文本顶点限制。</summary>
        private static ScrollRect Scroll(Transform panel, int x, int width)
        {
            var viewport = Box(panel, "Viewport", x, 104, width, 346, DARK);
            viewport.gameObject.AddComponent<RectMask2D>();
            var scroll = viewport.gameObject.AddComponent<ScrollRect>();
            scroll.horizontal = false;
            scroll.scrollSensitivity = 36;
            scroll.movementType = ScrollRect.MovementType.Clamped;
            scroll.viewport = viewport;
            scroll.content = Box(viewport, "Content", 0, 0, width, 0);
            return scroll;
        }

        /// <summary>等宽常驻标签，选中页不再改变其他入口的名称。</summary>
        private Button PageButton(RectTransform panel, int index) =>
            MakeButton(panel, Titles[index], 16 + index * (TAB_WIDTH + 6), 10, TAB_WIDTH, 36, TOOLBAR, () => ShowPage(Pages[index]));

        /// <summary>蓝图需要露出地图，关闭时返回打开前的页。监测和操作是通讯的子视图。</summary>
        private void ShowPage(string pageName)
        {
            if (canvasMap != null) CloseBlueprint();
            input.DeactivateInputField();
            if (pageName == "blueprint") { OpenBlueprint(); return; }
            bool showEvents = pageName == "events", showReplay = pageName == "history";
            bool chat = !showEvents && !showReplay;
            settings.gameObject.SetActive(showEvents);
            history.gameObject.SetActive(showReplay);
            communication.gameObject.SetActive(chat);
            settingsTab.image.color = showEvents ? ACCENT : TOOLBAR;
            historyTab.image.color = showReplay ? ACCENT : TOOLBAR;
            chatTab.image.color = chat ? ACCENT : TOOLBAR;
            replayError = null;
            if (chat) SelectTab(pageName == "operations");
            else Render();
        }

        /// <summary>创建会话面板和发送控件。</summary>
        private void Build(RectTransform shade)
        {
            var panel = Box(shade, "Console", 0, 0, WIDTH, HEIGHT, PANEL);
            panel.anchorMin = panel.anchorMax = panel.pivot = new Vector2(0.5f, 0.5f);
            Box(panel, "Title", 0, 0, WIDTH, 56, DARK);
            Box(panel, "Accent", 0, 0, 6, 56, ACCENT);
            chatTab = PageButton(panel, 0);
            settingsTab = PageButton(panel, 1);
            historyTab = PageButton(panel, 2);
            blueprintLauncher = PageButton(panel, 3);
            MakeButton(panel, "一键开局", 380, 10, 90, 36, ACCENT, RequestOpening);
            InstallBlueprint(panel,shade);
            connection = TextAt(panel, "", 14, 476, 0, 128, 56, GREEN, TextAnchor.MiddleRight);
            trainingButton = MakeButton(panel, "训练反馈：关", 612, 10, 130, 36, DARK, ToggleTraining);
            MakeButton(panel, "关闭", 754, 10, 54, 36, PANEL, Deactivate);
            communication = Box(panel, "Communication", 0, 0, WIDTH, HEIGHT);
            panel = communication;
            count = TextAt(panel, "", 17, 18, 58, 194, 44, Color.white);
            channelButton = MakeButton(panel, CHANNEL_LABELS[channelIndex], 216, 63, 170, 33, TOOLBAR, CycleChannel);
            rangeLauncher = MakeButton(panel, "框选区域", 398, 63, 122, 33, TOOLBAR, () => OpenRange());
            watchTab = MakeButton(panel, "监测规则", 534, 63, 133, 33, ACCENT, () => SelectTab(false));
            actionTab = MakeButton(panel, "操作记录", 671, 63, 133, 33, DARK, () => SelectTab(true));
            messages = Scroll(panel, 16, 504);
            rules = Scroll(panel, 534, 270);
            var edit = Box(panel, "Reply", 16, 465, 674, 56, DARK);
            var value = TextAt(edit, "", 17, 12, 4, 650, 48, Color.white);
            value.horizontalOverflow = HorizontalWrapMode.Overflow;
            var placeholder = TextAt(edit, "输入回复…", 17, 12, 4, 650, 48, MUTED);
            input = edit.gameObject.AddComponent<InputField>();
            input.targetGraphic = edit.GetComponent<Image>();
            input.textComponent = value;
            input.placeholder = placeholder;
            input.characterLimit = McpChat.MAX_TEXT;
            input.text = draft;
            input.onValueChanged.AddListener(text => draft = text);
            send = MakeButton(panel, "发送", 702, 465, 102, 56, ACCENT, Submit);
            input.interactable = send.interactable = channelIndex < 3;
            if (channelIndex >= 3) send.GetComponentInChildren<Label>().text = "只读";
            BuildSettings(console);
            BuildHistory(console);
            RefreshTrainingButton();
        }

        /// <summary>切换宿主训练反馈，设置保存到本机并跨游戏重启记忆。</summary>
        private void ToggleTraining()
        {
            var identity = Mod.Bridge.identity;
            identity.SetTrainingFeedback(!identity.TrainingFeedback);
            RefreshTrainingButton();
        }

        /// <summary>同步反馈按钮的当前持久设置。</summary>
        private void RefreshTrainingButton()
        {
            if (trainingButton != null) trainingButton.GetComponentInChildren<Label>().text =
                "训练反馈：" + (Mod.Bridge.identity.TrainingFeedback ? "开" : "关");
        }

        /// <summary>发送方只由宿主确定。</summary>
        private void Submit()
        {
            if (channelIndex >= 3 || string.IsNullOrWhiteSpace(input.text)) return;
            if (Mod.Bridge.attention.Mode == "training" && !Mod.Bridge.attention.DeveloperParticipation && channelIndex != 0) return;
            Mod.Bridge.Send("game", input.text, PLAYER_CHANNELS[channelIndex], "player", null, "chat");
            input.text = draft = "";
            Render();
        }

        private void CycleChannel()
        {
            if (!string.IsNullOrEmpty(input.text)) {
                count.text = "请先发送或清空输入";
                return;
            }
            var visible = VisibleChannelIndices(Mod.Bridge.attention.Mode == "training", Mod.Bridge.attention.DeveloperParticipation);
            int position = Array.IndexOf(visible, channelIndex);
            channelIndex = visible[(position + 1 + visible.Length) % visible.Length];
            if (channelIndex < heldDrafts.Length && heldDrafts[channelIndex] != null)
            {
                input.text = heldDrafts[channelIndex];
                heldDrafts[channelIndex] = null;
            }
            input.interactable = send.interactable = channelIndex < 3;
            send.GetComponentInChildren<Label>().text = channelIndex < 3 ? "发送" : "只读";
            revision = -1;
            Render();
        }

        /// <summary>按实际换行高度绘制一条记录。</summary>
        private static float Row(RectTransform content, float y, string title, string body, Color color)
        {
            float width = content.sizeDelta.x - 28;
            var name = TextAt(content, title, 14, 14, y, width, 24, color);
            float nameHeight = Mathf.Max(24, name.preferredHeight + 3);
            name.rectTransform.sizeDelta = new Vector2(width, nameHeight);
            var text = TextAt(content, body, 16, 14, y + nameHeight, width, 24, Color.white);
            float height = Mathf.Max(24, text.preferredHeight + 4);
            text.rectTransform.sizeDelta = new Vector2(width, height);
            y += nameHeight + height + 9;
            Box(content, "Line", 12, y, width + 4, 1, PANEL);
            return y + 10;
        }

        /// <summary>在数据变化时重绘列表。</summary>
        private static void ClearRows(RectTransform content)
        {
            foreach (Transform child in content) Destroy(child.gameObject);
        }

        /// <summary>常用指标显示中文，其他分组保留精确的定位条件。</summary>
        private static string DescribeRule(JToken spec)
        {
            var query = spec["query"];
            string group = (string)query["group"];
            string path = (string)spec["path"];
            string field = group + " · " + path;
            if (group == "status")
            {
                switch (path)
                {
                    case "cycle": field = "周期"; break;
                    case "paused": field = "暂停状态"; break;
                    case "duplicants": field = "复制人数"; break;
                    case "timeSeconds": field = "模拟秒数"; break;
                    case "speed": field = "速度档位"; break;
                }
            }
            else if (group == "resources" && path == "amount") field = "可用资源 · " + (string)query["tag"];
            else field = query.ToString(Newtonsoft.Json.Formatting.None) + "\n" + path;
            string op;
            switch ((string)spec["op"])
            {
                case "lt": op = "<"; break;
                case "lte": op = "≤"; break;
                case "gt": op = ">"; break;
                case "gte": op = "≥"; break;
                case "ne": op = "≠"; break;
                default: op = "="; break;
            }
            var value = spec["value"];
            string target = value.Type == JTokenType.Boolean ? ((bool)value ? "是" : "否") : value.ToString();
            return field + " " + op + " " + target;
        }

        /// <summary>切换右栏时保留对话和输入草稿。</summary>
        private void SelectTab(bool history, int offset = 0)
        {
            operations = history;
            page = offset;
            previousRules = null;
            watchTab.image.color = history ? DARK : ACCENT;
            actionTab.image.color = history ? ACCENT : DARK;
            Render();
            rules.verticalNormalizedPosition = 1;
        }

        /// <summary>按操作时间倒序分页，失败的动作显示游戏返回的原因。</summary>
        private void RenderOperations(McpActivity activity)
        {
            var entries = activity.entries;
            string key = page + "/" + entries.Count;
            if (key == previousRules) return;
            previousRules = key;
            var area = rules.content;
            ClearRows(area);
            float top = 10;
            if (entries.Count == 0) top = Row(area, top, "本次读档暂无操作", "这里只显示操作记录，退出存档后清空。", MUTED);
            int end = entries.Count - page * PAGE_SIZE;
            if (page > 0)
            {
                MakeButton(area, "查看更新的记录", 12, (int)top, 244, 30, PANEL, () => SelectTab(true, page - 1));
                top += 38;
            }
            for (int i = end - 1; i >= Math.Max(0, end - PAGE_SIZE); --i)
            {
                var entry = entries[i];
                top = Row(area, top, entry.time + "   " + (entry.failed ? "失败" : "已执行"),
                    entry.title + (string.IsNullOrEmpty(entry.detail) ? "" : "\n" + entry.detail),
                    entry.failed ? (Color)new Color32(255, 167, 175, 255) : GREEN);
            }
            if (end > PAGE_SIZE)
            {
                MakeButton(area, "查看更早的记录", 12, (int)top, 244, 30, PANEL, () => SelectTab(true, page + 1));
                top += 38;
            }
            area.sizeDelta = new Vector2(area.sizeDelta.x, top);
        }

        /// <summary>展示连接、历史与实际规则的状态、条件和动作。</summary>
        private void Render()
        {
            var bridge = Mod.Bridge;
            var panel = (RectTransform)connection.transform.parent;
            var screen = ((RectTransform)panel.parent).rect;
            if (screen.width > 0 && screen.height > 0)
                panel.localScale = Vector3.one * Mathf.Min(1f, screen.width / (WIDTH + 20), screen.height / (HEIGHT + 20));
            RefreshTrainingButton();
            if (canvasMap != null) { CheckEditorWorld(); return; }
            RenderSettings();
            RenderHistory();
            connection.text = bridge.events.Connected ? "已连接 · 监听中" : bridge.Recent ? "近 15 秒有通信" : "等待外部连接";
            connection.color = bridge.events.Connected || bridge.Recent ? GREEN : MUTED;
            if (!communication.gameObject.activeSelf) return;
            var chat = bridge.chat;
            var visibleChannels = VisibleChannelIndices(bridge.attention.Mode == "training", bridge.attention.DeveloperParticipation);
            if (!visibleChannels.Contains(channelIndex))
            {
                // 不把原本写给开发者的草稿带进助手私聊。
                if (channelIndex < heldDrafts.Length) heldDrafts[channelIndex] = input.text;
                channelIndex = 0;
                input.text = "";
                input.interactable = send.interactable = true;
                send.GetComponentInChildren<Label>().text = "发送";
                revision = -1;
            }
            if (revision != chat.Revision)
            {
                int shown = 0;
                string selected = PLAYER_CHANNELS[channelIndex];
                var content = messages.content;
                ClearRows(content);
                rangeLinks.Clear();
                float y = 10;

                foreach (var row in chat.Entries)
                {
                    string channel = (string)row["channel"] ?? "player-ai";
                    if (selected != "all" && channel != selected) continue;
                    shown++;
                    string source = (string)row["source"];
                    bool game = source == "game";
                    bool host = source == "host";
                    string time = DateTimeOffset.Parse((string)row["utc"]).ToLocalTime().ToString("MM-dd HH:mm:ss");
                    string sender = host ? "图书馆管理员" : game ? "玩家" : (string)row["sender"] == "developer" ? "开发者" : "游戏助手";
                    string taskId = (string)row["taskId"];
                    string badge = taskId != null && taskId.Length >= 8 ? "  #" + taskId.Substring(0,8) : "";
                    int index = Array.IndexOf(PLAYER_CHANNELS, channel);
                    string label = index >= 0 ? CHANNEL_LABELS[index] : "对话";
                    y = Row(content, y, sender + " · " + label + badge + "    " + time, (string)row["text"], game || host ? GREEN : (Color)new Color32(255,167,204,255));
                    y = RangeLinks(content, y, row);
                }
                content.sizeDelta = new Vector2(content.sizeDelta.x, y);
                count.text = "信道消息  " + shown + " / " + chat.Entries.Count;
                channelButton.GetComponentInChildren<Label>().text = CHANNEL_LABELS[channelIndex] + "  ›";
                if (shown == 0) {
                    y = Row(content,y,"暂无消息",channelIndex < 3 ? "点上方信道名称切换对话。" : "只读信道。请在管理页派发任务。",MUTED);
                    content.sizeDelta = new Vector2(content.sizeDelta.x,y);
                }
                messages.verticalNormalizedPosition = 0;
                revision = seen = chat.Revision;
            }
            if (operations) { RenderOperations(bridge.activity); return; }
            var list = bridge.Rules;
            string key = list.ToString(Newtonsoft.Json.Formatting.None);
            if (previousRules == key) return;
            previousRules = key;
            var area = rules.content;
            ClearRows(area);
            float top = 10;
            if (!list.HasValues) top = Row(area, top, "暂无监测规则", "外部工具注册的条件和自动操作会显示在这里。", MUTED);
            foreach (var rule in list)
            {
                var spec = rule["spec"];
                string state = (bool)rule["fault"] ? "异常" : (bool)rule["active"] ? "已满足" : "监测中";
                string action = (string)spec["action"];
                top = Row(area, top, state + "   " + (string)spec["id"],
                    DescribeRule(spec) + "\n"
                    + (action == "pause" ? "自动暂停" : action == "slow" ? "调至一档" : "仅通知")
                    + ((bool?)spec["once"] == true ? " · 一次" : ""), GREEN);
            }
            area.sizeDelta = new Vector2(area.sizeDelta.x, top);
        }

        /// <summary>调试命令复用真实按钮事件，不允许模型调用。</summary>
        internal static JObject Command(string method, JObject args)
        {
            if (method == "oni_blueprint") return ReadShared(args);
            if (method == "oni_stock_monitor") return StockMonitor.Command(args);
            if (method == "oni_test_blueprint") return TestBlueprint(args);
            if (method == "oni_rollback") return RollbackGame.Command(args);
            if (method == "oni_screenshot") { McpInput.Only(args); return Capture.Request(); }
            if (method == "oni_alert") return NativeAlert.Show(args);
            if (method == "platform_alert")
            {
                McpInput.Only(args, "text");
                if (RollbackGame.Pending || NativeAlert.Visible) return JObject.FromObject(new { shown = false });
                var result = NativeAlert.Show(args);
                result["shown"] = true;
                return result;
            }
            if (method == "oni_test_confirm") return NativeAlert.Confirm(args);
            bool reply = method == "oni_test_reply";
            if (reply) McpInput.Only(args, "text");
            else McpInput.Only(args, "open", "tab", "session", "click");
            string tab = args["tab"] == null ? null : McpInput.Text(args, "tab");
            if (tab != null && (tab != "operations" && tab != "watches" && Array.IndexOf(Pages,tab)<0 || (bool?)args["open"] == false))
                throw new ArgumentException("Expected operations, events, history or watches with open window");
            if (!reply && args["open"] != null && args["open"].Type != JTokenType.Boolean)
                throw new ArgumentException("Expected boolean open");
            string message = reply ? McpChat.Validate(args["text"]) : null;
            if (reply || tab != null || (bool?)args["open"] == true)
            {
                if (launcher == null) throw new InvalidOperationException("Toolbar not ready");
                launcher.onClick.Invoke();
                if (window == null) throw new InvalidOperationException("Cannot open chat");
                if (tab != null || reply) window.ShowPage(reply ? "chat" : tab);
            }
            else if ((bool?)args["open"] == false && window != null) window.Deactivate();
            if(args["click"]!=null)
            {
                if(window==null)throw new InvalidOperationException("Open communication window first");
                window.TestClick(args);
            }
            if (reply)
            {
                if (!string.IsNullOrEmpty(draft)) throw new InvalidOperationException("Unsent player draft");
                if (channelIndex >= 3) throw new InvalidOperationException("Read-only channel");
                window.input.text = message;
                window.send.onClick.Invoke();
                return Mod.Bridge.chat.Read();
            }
            return JObject.FromObject(new { button = launcher != null && launcher.gameObject.activeInHierarchy,
                open = window != null, tab = window == null ? null : window.currentTab, alert = NativeAlert.Visible,
                operations = Mod.Bridge.activity.entries.Count, notification = statusLine == null ? null : statusLine.text,
                connected = Mod.Bridge.Recent || Mod.Bridge.events.Connected,
                channel = PLAYER_CHANNELS[channelIndex], watches = Mod.Bridge.Rules.Count, messages = Mod.Bridge.chat.Entries.Count });
        }

        /// <summary>优先接收本窗口热键。</summary>
        public override float GetSortKey() => MODAL_SCREEN_SORT_KEY;
        /// <summary>阻止游戏工具穿透。</summary>
        public override bool IsModal() => true;
        /// <summary>保留输入法和文本编辑，Esc 关闭。</summary>
        public override void OnKeyDown(KButtonEvent e)
        {
            if (e.TryConsume(Action.Escape)) { if (openingDialog != null) CloseOpening(); else if(blueprintDialog!=null)CloseDialog();else if(canvasMap!=null)CloseBlueprint();else Deactivate(); }
            e.Consumed = true;
        }
        /// <summary>释放窗口引用。</summary>
        protected override void OnDeactivate() { window = null; base.OnDeactivate(); }
        /// <summary>跨存档不保留草稿或 UI。</summary>
        internal static void Reset()
        {
            if (window != null && KScreenManager.Instance != null) window.Deactivate();
            ResetBlueprint();
            NativeAlert.Reset();
            statusLine = null;
            hudFailed = false;
            launcher = null;
            window = null;
            draft = "";
            Array.Clear(heldDrafts, 0, heldDrafts.Length);
            channelIndex = 0;
            disabled = false;
        }
    }
}
