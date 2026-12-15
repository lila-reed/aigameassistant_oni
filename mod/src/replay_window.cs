using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;
using Button = UnityEngine.UI.Button;
using Label = UnityEngine.UI.Text;

namespace Lila.OniMcp
{
    /// <summary>运行时的本机复盘设置。共用存档框选，启动每个图层时锁定坐标。</summary>
    public sealed partial class ChatWindow
    {
        private RectTransform history;
        private Button historyTab;
        private Label span, region, subscriptions, moreRegions, usage, replayNote;
        private string replayError;
        /// <summary>窗口内各层共用下一次的范围，已登记订阅独立保存自己的坐标。</summary>
        private MapRange replayArea;
        private const int REPLAY_SIDE = 16;
        private readonly Dictionary<string, Button> replayControls = new Dictionary<string, Button>();
        private static readonly string[] AreaKeys = { "cells", "liquid", "gas", "tube", "solid", "logic" };
        private static readonly string[] AreaNames = { "地图格", "液体管道", "气体管道", "运载管道", "固体运输管道", "信号线路" };

        private void BuildHistory(RectTransform panel)
        {
            history = Box(panel, "Replay", 0, 56, WIDTH, HEIGHT - 56, PANEL);
            TextAt(history, "常规记录", 18, 20, 10, 165, 34, Color.white);
            TextAt(history, "按游戏时间滚动保留在本机，与存档文件分开。", 15, 210, 10, 590, 34, MUTED, TextAnchor.MiddleRight);
            HistoryButton("crew", 20, 50, 253);
            HistoryButton("device", 283, 50, 253);
            HistoryButton("agent", 546, 50, 254);
            TextAt(history, "保留周期", 17, 20, 101, 112, 36, Color.white);
            HistoryButton("less", 140, 100, 45, "−");
            span = TextAt(history, "", 18, 185, 101, 100, 36, Color.white, TextAnchor.MiddleCenter);
            HistoryButton("more", 285, 100, 45, "+");
            TextAt(history, "最多 6 周期。缩短后，超出范围的记录将失效。", 15, 334, 101, 466, 36, MUTED, TextAnchor.MiddleRight);
            Box(history, "Divider", 20, 151, 780, 1, DARK);
            TextAt(history, "局部记录", 18, 20, 157, 100, 38, Color.white);
            HistoryButton("area",120,157,125,"框选区域");
            region = TextAt(history, "", 15, 252, 157, 548, 38, MUTED, TextAnchor.MiddleRight);
            for (int i = 0; i < AreaKeys.Length; i++)
                HistoryButton(AreaKeys[i], 20 + 263 * (i%3), 201 + 42 * (i/3), 253);
            TextAt(history, "正在记录的区域", 16, 20, 281, 190, 29, GREEN);
            TextAt(history, "再次点击停止该层。每秒采样，持续 120 游戏秒。", 14, 211, 281, 589, 29, MUTED, TextAnchor.MiddleRight);
            subscriptions = TextAt(history, "", 14, 20, 311, 385, 81, Color.white, TextAnchor.UpperLeft);
            moreRegions = TextAt(history, "", 14, 414, 311, 386, 81, Color.white, TextAnchor.UpperLeft);
            Box(history, "Divider", 20, 392, 780, 1, DARK);
            usage = TextAt(history, "", 16, 20, 399, 780, 35, GREEN);
            replayNote = TextAt(history, "", 15, 20, 435, 780, 33, MUTED);
            history.gameObject.SetActive(false);
        }

        private void HistoryButton(string key, int x, int y, int width, string title = "")
        {
            var button = MakeButton(history, title, x, y, width, 38, DARK, () => HistoryClick(key));
            button.name = "Lila.Replay." + key;
            replayControls[key] = button;
        }

        /// <summary>确认选区时重新核对范围。只选区域不会隐式开启记录。</summary>
        private void ApplyReplayArea(string key)
        {
            var area = ReadRange();
            int width = area.Right-area.X+1, height = area.Top-area.Y+1;
            if (width > REPLAY_SIDE || height > REPLAY_SIDE || width*height > McpReplay.MAX_CELLS)
                throw new ArgumentException("宽高各限 16 格，所有图层累计最多 64 格。请缩小选区。");
            replayArea = area;
            CloseBlueprint();
            if (key != "area") HistoryClick(key);
            else RenderHistory();
        }

        /// <summary>先选层时直接进入框选，已有范围可重复用于不同图层。</summary>
        private void HistoryClick(string key)
        {
            var state = Mod.Bridge.replay;
            replayError = null;
            try
            {
                if (key == "area") OpenRange(replayArea, key);
                else if (Array.IndexOf(AreaKeys, key) < 0) state.Configure(key);
                else
                {
                    string id = "ui-" + key;
                    if (state.Has(id)) state.Record(new JObject { ["op"] = "remove", ["id"] = id }, true);
                    else
                    {
                        if (replayArea == null || replayArea.World != state.World)
                        {
                            OpenRange(null,key);
                            return;
                        }
                        var p = replayArea;
                        var args = new JObject
                        {
                            ["op"] = "add",
                            ["id"] = id,
                            ["group"] = key == "cells" ? "cells" : "pipes",
                            ["world"] = state.World,
                            ["x"] = p.X,
                            ["y"] = p.Y,
                            ["width"] = p.Right-p.X+1,
                            ["height"] = p.Top-p.Y+1,
                            ["seconds"] = 120
                        };
                        if (key != "cells") args["layer"] = key;
                        state.Record(args, true);
                    }
                }
            }
            catch (Exception) { replayError = "登记失败。请确认选区已揭示，累计不超过 8 项、64 格（各层分别计数）。"; }
            RenderHistory();
        }

        private void ReplayToggle(string key, string title, bool enabled)
        {
            var b = replayControls[key];
            b.image.color = enabled ? ON : DARK;
            b.GetComponentInChildren<Label>().text = (enabled ? "[开] " : "[关] ") + title;
        }

        /// <summary>仅展开本页时刷新轻量摘要，不读取磁盘历史正文。</summary>
        private void RenderHistory()
        {
            if (!history.gameObject.activeSelf) return;
            var state = Mod.Bridge.replay;
            if (state.log.Session == null) return;
            ReplayToggle("crew", "全部复制人记录", state.Crew);
            ReplayToggle("device", "全部设备记录", state.Device);
            ReplayToggle("agent", "允许助手局部记录", state.Agent);
            span.text = state.log.Cycles + " 周期";
            replayControls["less"].interactable = state.log.Cycles > 1;
            replayControls["more"].interactable = state.log.Cycles < McpReplay.MAX_CYCLES;
            if (replayArea != null && replayArea.World != state.World) replayArea=null;
            var p = replayArea;
            region.text = p == null ? "先框选或点选图层 · 每边 ≤ 16 格，合计 ≤ 64 格"
                : p.Bounds + "　" + (p.Right-p.X+1) + " × " + (p.Top-p.Y+1) + " 格　仅用于新记录";
            for (int i = 0; i < AreaKeys.Length; i++) ReplayToggle(AreaKeys[i], AreaNames[i], state.Has("ui-" + AreaKeys[i]));
            var status = state.Query(new JObject());
            var lines = new List<string>();
            foreach (JObject s in status["subscriptions"])
            {
                string title = (bool)s["player"] ? "玩家" : "助手";
                var area = AreaNames[Array.IndexOf(AreaKeys, (string)s["layer"] ?? "cells")];
                title += " · " + area + "  (" + s["x"] + ", " + s["y"] + ")  " + s["width"] + "×" + s["height"] + "  剩余 " + Math.Ceiling((double)s["until"] - state.log.Now) + " 秒";
                lines.Add(title);
            }
            subscriptions.text = lines.Count == 0 ? "暂无局部记录。区域订阅在到期或离开存档时结束。" : string.Join("\n", lines.GetRange(0, Math.Min(4, lines.Count)));
            moreRegions.text = lines.Count > 4 ? string.Join("\n", lines.GetRange(4, lines.Count - 4)) : "";
            var storage = status["storage"];
            usage.text = "本次已记 " + storage["events"] + " 条　　 日志缓冲 " + ((int)storage["retainedBufferBytes"] / 1024) + " KiB　　 本机临时文件 " + ((int)storage["diskBytes"] / 1048576d).ToString("0.00") + " / 64 MiB";
            var problem = replayError ?? state.Problem ?? (state.log.Warning != null ? "临时文件读写异常" : null) ??
                ((int)status["dropped"] > 0 || (bool)status["limited"] ? "容量受限，有记录缺失。请减少局部记录。" : null);
            replayNote.color = problem == null ? MUTED : CAUTION;
            replayNote.text = problem ?? "可在通讯中请助手按复制人、设备或具体地点复盘。读取旧时间线需要单独指定。";
        }
    }
}
