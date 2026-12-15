using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;
using UnityEngine.UI;
using Button = UnityEngine.UI.Button;
using Label = UnityEngine.UI.Text;

namespace Lila.OniMcp
{
    /// <summary>运行中可改的事件设置，复用通讯窗口样式、屏幕栈及按键隔离。</summary>
    public sealed partial class ChatWindow
    {
        private RectTransform settings, proposal;
        private Label settingsNote, eventStatus;
        private Button settingsTab, acceptButton, declineButton;
        private readonly Dictionary<string, Button> controls = new Dictionary<string, Button>();
        private ScrollRect proposalScroll;
        private string shownOffer;
        private static readonly string[] ModeLabels = { "待机", "辅助", "接管模式 建设中", "训练" };
        private static readonly string[] ModeTips = {
            "仅监测。不会因事件唤醒助手。紧急暂停独立生效。",
            "助手会在通讯窗口给出建议，只有你同意后才能代办该次事件。",
            "接管模式建设中。",
            "需助手和所选参与者在线。等待派发，暂停自动值守。"
        };
        private static readonly Color ON = new Color32(51, 104, 105, 255);
        private static readonly Color RISK = new Color32(255, 166, 170, 255);
        private static readonly Color CAUTION = new Color32(255, 211, 128, 255);
        private static readonly string[] Groups = { "", "紧急", "警报", "机会", "可选" };

        private void BuildSettings(RectTransform panel)
        {
            // 待处理建议与聊天并排，始终使用按钮批准，不能由文本触发。
            proposal = Box(communication, "Proposal", 530, 58, 278, 396, PANEL);
            TextAt(proposal, "是否由助手代办？", 17, 8, 0, 260, 43, GREEN);
            proposalScroll = Scroll(proposal, 4, 270);
            proposalScroll.viewport.anchoredPosition = new Vector2(4, -45);
            proposalScroll.viewport.sizeDelta = new Vector2(270, 300);
            acceptButton = MakeButton(proposal, "同意本次代办", 4, 354, 150, 38, ACCENT, () => Choose(true));
            declineButton = MakeButton(proposal, "不用了", 160, 354, 114, 38, DARK, () => Choose(false));
            proposal.gameObject.SetActive(false);

            settings = Box(panel, "Events", 0, 56, WIDTH, HEIGHT - 56, PANEL);
            TextAt(settings, "值守模式", 17, 20, 12, 95, 38, Color.white);
            for (int index = 0; index < McpAttention.Modes.Length; index++)
            {
                string mode = McpAttention.Modes[index];
                controls[mode] = MakeButton(settings, ModeLabels[index], 118 + index * 122, 12, 116, 38, DARK, () => Change(mode));
                controls[mode].interactable = McpAttention.ModeAvailable(mode);
                if (!controls[mode].interactable) controls[mode].GetComponentInChildren<Label>().fontSize = 12;
            }
            controls["emergency"] = MakeButton(settings, "紧急暂停", 622, 12, 178, 38, DARK, () => Change("emergency"));
            settingsNote = TextAt(settings, "", 16, 20, 55, 780, 30, MUTED);
            Box(settings, "Divider", 20, 91, 780, 1, DARK);
            TextAt(settings, "通报事件", 18, 20, 99, 148, 36, Color.white);
            TextAt(settings, "已选项目会通报助手，紧急暂停只适用于已选的紧急事件。", 15, 183, 99, 617, 36, MUTED, TextAnchor.MiddleRight);
            int i = 0;
            foreach (var rule in McpAttention.Catalog)
            {
                string key = rule.type;
                var toggle = MakeButton(settings, "", 20 + i % 3 * 262, 135 + i / 3 * 34, 256, 31, DARK, () => Change(key));
                controls[key] = toggle;
                toggle.name = "Lila.Event." + key;
                i++;
            }
            eventStatus = TextAt(settings, "", 15, 20, 409, 780, 28, GREEN);
            TextAt(settings, "辅助和训练模式可通过管理台派发任务。平台按存档同步待机、辅助或训练模式。", 15, 20, 438, 780, 28, MUTED);
            settings.gameObject.SetActive(false);
        }

        private void Change(string key)
        {
            Mod.Bridge.attention.Configure(key);
            RenderSettings();
        }

        private void Choose(bool accepted)
        {
            if (shownOffer == (string)Mod.Bridge.attention.Offer?["id"]) Mod.Bridge.attention.Decide(accepted);
            RenderSettings();
        }

        private void RenderSettings()
        {
            var state = Mod.Bridge.attention;
            var offer = state.Offer;
            bool waiting = offer != null && (string)offer["state"] == "waiting" && state.Online;
            if (proposal.gameObject.activeSelf != waiting) proposal.gameObject.SetActive(waiting);
            if (waiting && (string)offer["id"] != shownOffer)
            {
                shownOffer = (string)offer["id"];
                var area = proposalScroll.content;
                ClearRows(area);
                var height = Row(area, 10, "仅限本次建议，三分钟后失效", (string)offer["text"], MUTED);
                area.sizeDelta = new Vector2(270, height);
                proposalScroll.verticalNormalizedPosition = 1;
            }
            if (!settings.gameObject.activeSelf) return;
            for (int i = 0; i < McpAttention.Modes.Length; i++)
            {
                bool chosen = state.Mode == McpAttention.Modes[i];
                var button = controls[McpAttention.Modes[i]];
                button.image.color = !button.interactable ? (Color)new Color32(54, 58, 61, 255) : chosen ? ACCENT : DARK;
                button.GetComponentInChildren<Label>().color = button.interactable ? Color.white : MUTED;
                if (chosen) settingsNote.text = ModeTips[i];
            }
            if (state.RequestedMode != null) settingsNote.text += "  ·  待平台确认：" + state.RequestedMode;
            var emergency = controls["emergency"];
            emergency.image.color = state.Emergency ? ACCENT : DARK;
            emergency.GetComponentInChildren<Label>().text = "本地紧急暂停　" + (state.Emergency ? "开" : "关");
            foreach (var rule in McpAttention.Catalog)
            {
                var toggle = controls[rule.type];
                bool on = state.Enabled(rule.type);
                toggle.image.color = on ? ON : DARK;
                var label = toggle.GetComponentInChildren<Label>();
                label.color = !on ? MUTED : rule.priority == 1 ? RISK : rule.priority == 2 ? CAUTION : Color.white;
                label.text = (on ? "[开] " : "[关] ") + Groups[rule.priority] + " · " + rule.label + (state.Active(rule.type) ? " !" : "");
            }
            eventStatus.text = state.Error ?? ((state.PlatformOnline ? "平台已连接" : "平台未连接") + "　·　" + (state.Online ? "值守已连接" : "值守未连接") + "　·　当前 " + state.Count + " 项事件　·　! 表示正在发生");
        }

        /// <summary>自动化只能在玩家已开启沙盒的本次会话中按实际 UI 按钮。</summary>
        private void TestClick(JObject args)
        {
            if (!SandboxCommands.Enabled || McpInput.Text(args, "session") != Mod.Bridge.identity.Session)
                throw new InvalidOperationException("Test click requires current sandbox session");
            var key = McpInput.Text(args, "click");
            if (canvasMap != null) throw new InvalidOperationException("Finish map selection first");
            if (history.gameObject.activeSelf)
            {
                if (!replayControls.TryGetValue(key, out var control) || !control.interactable)
                    throw new InvalidOperationException("Unknown or disabled replay control");
                control.onClick.Invoke();
                return;
            }
            if (key == "channel" && !settings.gameObject.activeSelf && canvasMap == null)
            {
                channelButton.onClick.Invoke();
                return;
            }
            if (key == "accept" || key == "decline")
            {
                if (!proposal.gameObject.activeInHierarchy) throw new InvalidOperationException("No visible proposal");
                (key == "accept" ? acceptButton : declineButton).onClick.Invoke();
                return;
            }
            if (!settings.gameObject.activeSelf || !controls.TryGetValue(key, out var button))
                throw new InvalidOperationException("Open events tab first or check button");
            button.onClick.Invoke();
        }
    }
}

