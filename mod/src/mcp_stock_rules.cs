using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>存档自有的库存预警。只持久化规则及是否已通知，不把库存样本写入存档。</summary>
    internal sealed class McpStockRules
    {
        private const string FIELD = "lilaOniStockRulesV1";
        internal const int LIMIT = 128;
        internal sealed class Rule
        {
            internal string Id, Metric, Item, Comparison;
            internal int World;
            internal double Threshold;
            internal bool Enabled, Latched, Pending, Known;
            internal double? Value, SampleSeconds;

            // 保持条件满足时只触发一次。读数不可用不能解除已发出的警报。
            internal bool Observe(bool ready, double value, double seconds)
            {
                Known = Enabled && ready && !double.IsNaN(value) && !double.IsInfinity(value) && value >= 0
                    && !double.IsNaN(seconds) && !double.IsInfinity(seconds) && seconds >= 0;
                if (!Known) return false;
                Value = value;
                SampleSeconds = seconds;
                bool match = Comparison == "lt" ? value < Threshold : value > Threshold;
                if (!match) { Latched = false; return false; }
                if (Latched) return false;
                Latched = Pending = true;
                return true;
            }

            internal JObject Describe(bool save)
            {
                var row = new JObject {
                    ["id"] = Id, ["world"] = World, ["metric"] = Metric,
                    ["comparison"] = Comparison, ["threshold"] = Threshold,
                    ["enabled"] = Enabled, ["latched"] = Latched && (!save || !Pending)
                };
                if (Item != null) row["item"] = Item;
                if (!save)
                {
                    row["known"] = Known;
                    row["value"] = Value;
                    row["sampleSeconds"] = SampleSeconds;
                }
                return row;
            }
        }

        private readonly List<Rule> entries = new List<Rule>();
        internal IReadOnlyList<Rule> Entries => entries;
        internal int Revision { get; private set; }

        // 读档时主星可能先报 HasValidCount，再分批登记容器里的存货。暂停等待不能代替模拟。
        private const int RECOUNT_SECONDS = 20;
        private double? loadedAt;
        internal int RecountSeconds { get; private set; }

        internal bool WaitingForRecount(double seconds)
        {
            if (RecountSeconds <= 0) return false;
            if (double.IsNaN(seconds) || double.IsInfinity(seconds) || seconds < 0) return true;
            if (!loadedAt.HasValue || seconds < loadedAt.Value) loadedAt = seconds;
            double elapsed = seconds - loadedAt.Value;
            RecountSeconds = (int)Math.Ceiling(Math.Max(0d, RECOUNT_SECONDS - elapsed));
            return RecountSeconds > 0;
        }

        private static Rule Parse(JObject row, string id)
        {
            string metric = McpInput.Text(row, "metric");
            bool stock = metric == "amount" || metric == "total";
            if (!stock && metric != "foodKcal" && metric != "batteryJ") throw new ArgumentException("未知监控项目。");
            if (!stock && row["item"] != null) throw new ArgumentException("该项目不接受材料名称。");
            string comparison = McpInput.Text(row, "comparison");
            if (comparison != "lt" && comparison != "gt") throw new ArgumentException("请选择低于或超过。");
            var amount = row["threshold"];
            if (amount == null || (amount.Type != JTokenType.Float && amount.Type != JTokenType.Integer))
                throw new ArgumentException("阈值必须是数值。");
            double threshold = (double)amount;
            if (double.IsNaN(threshold) || double.IsInfinity(threshold) || threshold < 0 || threshold > 1e15)
                throw new ArgumentException("阈值超出范围。");
            return new Rule {
                Id = id, World = McpInput.Int(row, "world", 0, int.MaxValue),
                Metric = metric, Item = stock ? McpInput.Text(row, "item") : null,
                Comparison = comparison, Threshold = threshold, Enabled = true
            };
        }

        internal void Change(JObject args, Func<Rule, bool> validate)
        {
            string op = McpInput.Text(args, "op");
            Rule current = null;
            if (args["id"] != null || op != "set")
            {
                string id = McpInput.Text(args, "id");
                current = entries.Find(r => r.Id == id);
                if (current == null) throw new ArgumentException("规则已移除，请刷新。");
            }
            switch (op)
            {
                case "set":
                    McpInput.Only(args, "session", "revision", "op", "id", "world", "metric", "item", "comparison", "threshold");
                    if (current == null && entries.Count >= LIMIT) throw new ArgumentException("已达本档规则上限。");
                    var rule = Parse(args, current?.Id ?? Guid.NewGuid().ToString("N"));
                    if (!validate(rule)) throw new ArgumentException("地点或物品不可用，请刷新后重试。");
                    if (entries.Any(r => r != current && r.World == rule.World && r.Metric == rule.Metric &&
                        r.Item == rule.Item && r.Comparison == rule.Comparison))
                        throw new ArgumentException("同一项目已有该方向的监控，请编辑现有规则。");
                    if (current == null) entries.Add(rule);
                    else
                    {
                        rule.Enabled = current.Enabled;
                        entries[entries.IndexOf(current)] = rule;
                    }
                    break;
                case "enabled":
                    McpInput.Only(args, "session", "revision", "op", "id", "enabled");
                    if (args["enabled"]?.Type != JTokenType.Boolean) throw new ArgumentException("请指定是否启用。");
                    bool enabled = (bool)args["enabled"];
                    if (enabled && !validate(current)) throw new ArgumentException("地点或物品不可用。");
                    current.Enabled = enabled;
                    current.Latched = current.Pending = current.Known = false;
                    break;
                case "remove":
                    McpInput.Only(args, "session", "revision", "op", "id");
                    entries.Remove(current);
                    break;
                default: throw new ArgumentException("未知的监控操作。");
            }
            Revision++;
        }

        internal byte[] Attach(byte[] bytes)
        {
            if (entries.Count == 0) return bytes;
            var header = McpChat.Parse(bytes);
            header[FIELD] = new JArray(entries.Select(r => r.Describe(true)));
            return Encoding.UTF8.GetBytes(header.ToString(Formatting.None));
        }

        internal void Clear()
        {
            entries.Clear();
            Revision = RecountSeconds = 0;
            loadedAt = null;
        }

        internal void Restore(byte[] bytes)
        {
            Clear();
            RecountSeconds = RECOUNT_SECONDS;
            if (!(McpChat.Parse(bytes)[FIELD] is JArray rows)) return;
            foreach (var row in rows.OfType<JObject>().Take(LIMIT))
            {
                try
                {
                    if (!Guid.TryParseExact((string)row["id"], "N", out var id) || entries.Any(r => r.Id == id.ToString("N"))) continue;
                    var rule = Parse(row, id.ToString("N"));
                    rule.Enabled = row["enabled"]?.Type == JTokenType.Boolean && (bool)row["enabled"];
                    rule.Latched = rule.Enabled && row["latched"]?.Type == JTokenType.Boolean && (bool)row["latched"];
                    entries.Add(rule);
                }
                catch (Exception) { /* 旧档中的单条损坏规则不影响其余项目和原版载入。 */ }
            }
        }
    }
}
