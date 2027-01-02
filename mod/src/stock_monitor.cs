using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>仅由游戏主线程运行。看板关闭、平台退出及普通助手断开都不清除玩家的库存规则。</summary>
    internal static class StockMonitor
    {
        internal static readonly McpStockRules Rules = new McpStockRules();
        private static float next;
        private static bool logged;
        private static string lastReport;
        private static double? lastSeconds;

        internal static void Clear()
        {
            Rules.Clear();
            lastReport = null;
            lastSeconds = null;
            next = 0;
            logged = false;
        }

        internal static JObject Describe()
        {
            return new JObject {
                ["revision"] = Rules.Revision, ["planning"] = ShortagePlanning.Enabled,
                ["recountSeconds"] = Rules.RecountSeconds,
                ["rules"] = new JArray(Rules.Entries.Select(rule => rule.Describe(false))),
                ["lastReport"] = lastReport, ["lastSeconds"] = lastSeconds
            };
        }

        private static WorldContainer FindWorld(int id)
        {
            foreach (var world in ClusterManager.Instance.WorldContainers)
                if (world != null && world.id == id && (world.IsDiscovered || world.IsModuleInterior)) return world;
            return null;
        }

        internal static JObject Command(JObject args)
        {
            string session = McpInput.Text(args, "session");
            if (session != Mod.Bridge.identity.Session || McpInput.Int(args, "revision", 0, int.MaxValue) != Rules.Revision)
                throw new InvalidOperationException("存档或监控设置已经变化，请刷新看板后重试。");
            if (McpInput.Text(args, "op") == "planning")
            {
                McpInput.Only(args, "session", "revision", "op", "enabled");
                if (args["enabled"]?.Type != JTokenType.Boolean) throw new ArgumentException("请指定是否开启缺料规划。");
                ShortagePlanning.SetEnabled((bool)args["enabled"]);
                if (ShortagePlanning.Enabled != (bool)args["enabled"]) throw new InvalidOperationException("游戏未能保存缺料规划设置。");
            }
            else
            {
                Rules.Change(args, rule => FindWorld(rule.World) != null &&
                    (rule.Item == null || DashboardInventory.TryGetItem(rule.Item, out _, out _)));
                next = 0;
            }
            return new JObject { ["session"] = session, ["monitor"] = Describe() };
        }

        // 弹窗只显示由游戏本地读到的名称。用文字表达大小关系，避免富文本标记。
        private static string Plain(string name)
        {
            string value = (name ?? "").Replace('<','＜').Replace('>','＞').Replace('\n',' ').Replace('\r',' ');
            return value.Length > 18 ? value.Substring(0, 17) + "…" : value;
        }

        private static string Number(double value)
        {
            return value.ToString("G7", CultureInfo.InvariantCulture);
        }

        private static string Line(McpStockRules.Rule rule, out string summary)
        {
            var world = FindWorld(rule.World);
            string place = world?.GetComponent<ClusterGridEntity>()?.Name ?? world?.worldName ?? ("地点 " + rule.World);
            string name = "食物", unit = "千卡";
            if (rule.Item != null)
            {
                if (!DashboardInventory.TryGetItem(rule.Item, out name, out unit)) { name = rule.Item; unit = ""; }
                if (unit == "kcal") unit = "千卡";
                name = Plain(name) + (rule.Metric == "amount" ? "可用量" : "总量");
            }
            else if (rule.Metric == "batteryJ") { name = "仿生备用电量"; unit = "J"; }
            summary = name + (rule.Comparison == "lt" ? "低于" : "超过") + Number(rule.Threshold) + " " + unit;
            return Plain(place) + " · " + name + " " + Number(rule.Value.Value) + " " + unit +
                (rule.Comparison == "lt" ? "，低于 " : "，超过 ") + Number(rule.Threshold) + " " + unit;
        }

        internal static void Tick(float now, double secondsSinceStart)
        {
            if (Rules.WaitingForRecount(secondsSinceStart) || Rules.Entries.Count == 0 || now < next) return;
            next = now + 2f;
            try
            {
                bool hit = false;
                var pending = new List<McpStockRules.Rule>();
                var readings = new Dictionary<(int, string, string), (bool ready, double value, double seconds)>();
                foreach (var rule in Rules.Entries)
                {
                    if (!rule.Enabled) continue;
                    if (!rule.Pending)
                    {
                        var key = (rule.World, rule.Metric, rule.Item);
                        if (!readings.TryGetValue(key, out var reading))
                        {
                            bool ready = DashboardInventory.TryReadMetric(rule.World, rule.Metric, rule.Item, out double value, out double seconds);
                            reading = (ready, value, seconds);
                            readings.Add(key, reading);
                        }
                        hit |= rule.Observe(reading.ready, reading.value, reading.seconds);
                    }
                    if (rule.Pending) pending.Add(rule);
                }
                if (pending.Count == 0) return;
                if (hit) Mod.Bridge.attention.PlayerControl();
                var speed = SpeedControlScreen.Instance;
                if (!speed.IsPaused) speed.Pause(false);
                var lines = new List<string>();
                string summary = null;
                int length = 0;
                foreach (var rule in pending)
                {
                    string line = Line(rule, out string label);
                    if (summary == null) summary = label;
                    if (length + line.Length > 190 || lines.Count == 4) break;
                    lines.Add(line);
                    length += line.Length + 1;
                }
                if (pending.Count > lines.Count) lines.Add("另有 " + (pending.Count - lines.Count) + " 项，请查看殖民地看板。");
                string text = string.Join("\n", lines);
                if (speed.IsPaused) PauseNotice.Show(text, summary);
                if (NativeAlert.Visible || RollbackGame.Pending) return;
                NativeAlert.Show(new JObject { ["text"] = text }, "库存预警 · 游戏已暂停");
                lastReport = text;
                lastSeconds = GameClock.Instance.GetTimeAsDouble();
                foreach (var rule in pending) rule.Pending = false;
                Mod.Bridge.activity.Record("库存预警暂停", text);
                logged = false;
            }
            catch (Exception e)
            {
                // 暂时不可用的弹窗在下次采样重试，不影响原来的 MCP、研究或游戏模拟。
                if (!logged) Debug.LogWarning("[Lila.OniMcp] Stock monitor: " + e.Message);
                logged = true;
            }
        }
    }
}
