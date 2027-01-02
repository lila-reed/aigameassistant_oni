using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>存档内的上升沿规则。查询字段只读，不允许脚本或表达式执行。</summary>
    internal sealed class McpWatches
    {
        /// <summary>单条规则的运行状态。</summary>
        private sealed class Rule
        {
            /// <summary>原始规则。</summary>
            internal JObject spec;
            /// <summary>上次条件是否成立。</summary>
            internal bool active;
            /// <summary>故障时只发送一次事件。</summary>
            internal bool fault;
        }

        /// <summary>最大规则数，用于限制周期性采样开销。</summary>
        private const int MAX_RULES = 16;
        /// <summary>按调用方提供的编号管理。</summary>
        private readonly Dictionary<string, Rule> rules = new Dictionary<string, Rule>();

        /// <summary>常用指标显示中文，其他分组保留精确的定位条件。</summary>
        internal static string DescribeRule(JToken spec, bool compact = false)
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
            else if (compact) field = path;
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

        /// <summary>字段路径以点分段，数组使用非负下标。</summary>
        private static JToken Value(IMcpGame game, JObject spec, out bool available)
        {
            var query = spec["query"] as JObject;
            if (query == null) throw new ArgumentException("Expected query");
            if ((string)query["group"] == "construction") throw new ArgumentException("Scene-wide construction scan is query-only");
            JToken current = game.Read(query);
            available = (string)query["group"] != "world_resources" || (string)spec["path"] == "inventoryReady"
                || (bool?)current["inventoryReady"] != false;
            foreach (var key in Text(spec, "path").Split('.'))
            {
                if (current is JObject obj) current = obj[key];
                else if (current is JArray list && int.TryParse(key, out int index) && index >= 0 && index < list.Count)
                    current = list[index];
                else current = null;
                if (current == null) throw new ArgumentException("Missing field: " + key);
            }
            return current;
        }

        /// <summary>数字允许不同精度，布尔与字符串仅支持等于和不等于。</summary>
        private static bool Matches(JToken actual, JObject spec)
        {
            var target = spec["value"];
            string op = Text(spec, "op");
            if (target == null) throw new ArgumentException("Missing value");
            if ((actual.Type == JTokenType.Float || actual.Type == JTokenType.Integer) &&
                (target.Type == JTokenType.Float || target.Type == JTokenType.Integer))
            {
                double x = (double)actual, y = (double)target;
                switch (op)
                {
                    case "lt": return x < y;
                    case "lte": return x <= y;
                    case "gt": return x > y;
                    case "gte": return x >= y;
                    case "eq": return x == y;
                    case "ne": return x != y;
                }
            }
            if (actual.Type == target.Type && (actual.Type == JTokenType.String || actual.Type == JTokenType.Boolean))
            {
                if (op == "eq") return JToken.DeepEquals(actual, target);
                if (op == "ne") return !JToken.DeepEquals(actual, target);
            }
            throw new ArgumentException("Invalid comparison or value type");
        }

        /// <summary>先核实路径与操作，重复注册相同规则不会再次触发。</summary>
        internal JObject Register(IMcpGame game, JObject spec)
        {
            Only(spec, "id", "query", "path", "op", "value", "action", "once");
            string id = Text(spec, "id");
            if (spec["once"] != null && spec["once"].Type != JTokenType.Boolean) throw new ArgumentException("Expected boolean once");
            if (spec["action"] != null && !new[] { "pause", "slow" }.Contains(Text(spec, "action")))
                throw new ArgumentException("Automatic action must be pause or slow");
            if (rules.TryGetValue(id, out var prior))
            {
                if (!JToken.DeepEquals(prior.spec, spec)) throw new ArgumentException("Remove existing watch before changing it");
            }
            else
            {
                if (rules.Count >= MAX_RULES) throw new InvalidOperationException("Watch limit reached");
                Matches(Value(game, spec, out _), spec);
                rules.Add(id, new Rule { spec = spec });
            }
            return new JObject { ["registered"] = id };
        }

        /// <summary>删除指定规则。</summary>
        internal JObject Remove(JObject args)
        {
            Only(args, "id");
            return new JObject { ["removed"] = rules.Remove(Text(args, "id")) };
        }

        /// <summary>断线重连后枚举现存规则。</summary>
        internal JObject Describe() => JObject.FromObject(new { watches = rules.Values.Select(r => new { r.spec, r.active, r.fault }) });

        /// <summary>避免在下一个存档执行旧规则。</summary>
        internal void Clear() => rules.Clear();
        /// <summary>实际注册数量，区分新建与重试。</summary>
        internal int Count => rules.Count;

        /// <summary>首次为真以及之后每次从假变真时触发，自动操作先于网络投递。</summary>
        internal void Sample(IMcpGame game, McpEvents events, McpActivity activity)
        {
            if (rules.Count == 0) return;
            foreach (var pair in rules.ToArray())
            {
                var rule = pair.Value;
                var spec = rule.spec;
                try
                {
                    var value = Value(game, spec, out bool available);
                    if (!available) continue;
                    bool next = Matches(value, spec);
                    bool trigger = next && !rule.active;
                    rule.active = next;
                    rule.fault = false;
                    if (!trigger) continue;
                    string action = (string)spec["action"];
                    var data = new JObject { ["watchId"] = pair.Key, ["value"] = value, ["action"] = action };
                    if (action != null)
                    {
                        try
                        {
                            data["result"] = action == "pause" ? game.Execute("pause", new JObject())
                                : game.Execute("speed", new JObject { ["level"] = 1 });
                            if (action == "pause" && (bool?)data["result"]?["paused"] == true)
                                game.ShowPauseReason(DescribeRule(spec, compact: true) + "（" + pair.Key + "）");
                        }
                        catch (Exception e) { data["error"] = e.Message; }
                        activity.Record(action == "pause" ? "自动暂停" : "自动调至一档", pair.Key, (string)data["error"]);
                    }
                    events.Publish("condition", data);
                    if ((bool?)spec["once"] == true) rules.Remove(pair.Key);
                }
                catch (Exception e)
                {
                    if (!rule.fault) events.Publish("watch_error", new JObject { ["watchId"] = pair.Key, ["error"] = e.Message });
                    rule.fault = true;
                }
            }
        }
    }
}
