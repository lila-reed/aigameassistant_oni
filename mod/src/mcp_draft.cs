using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>主线程选人快照和有界重抽任务；网络线程只提交 JSON 请求。</summary>
    internal sealed class McpDraft
    {
        /// <summary>原生开局固定三个槽位。</summary>
        internal const int SLOTS = 3;
        /// <summary>自动重抽整组的最长墙钟时间。</summary>
        private const int MAX_SECONDS = 600;
        /// <summary>等待一次原生生成回执的最长时间。</summary>
        private static readonly TimeSpan ROLL_TIMEOUT = TimeSpan.FromSeconds(15);
        /// <summary>候选连续两次采样不变后才触发，避免动画中重复重抽。</summary>
        private const int STABLE_SAMPLE_COUNT = 2;
        /// <summary>候选快照与其版本号。</summary>
        private JObject snapshot;
        internal readonly McpOptional optional = new McpOptional();

        internal object EditCandidate(Func<object> edit)
        {
            lock (this)
            {
                if (pending != null || (bool?)auto?["running"] == true || waitingForChange)
                    throw new InvalidOperationException("Wait for reroll to finish");
                try { return edit(); }
                finally { snapshot = null; stableSamples = 0; }
            }
        }
        /// <summary>待主线程验证快照后执行的一次显式操作。</summary>
        private JObject pending;
        /// <summary>手动选人时不允许工具替玩家确认。</summary>
        private bool manualSelection;
        /// <summary>两次相同快照之间的稳定采样数。</summary>
        private int stableSamples;
        /// <summary>直到条件满足、停止或超时的任务配置及结果。</summary>
        private JObject auto;
        /// <summary>退出界面后可查询停止原因，下一次开局不沿用该记录。</summary>
        private bool leftScreen;
        /// <summary>自动任务的总体截止时间。</summary>
        private System.DateTime autoDeadline;
        /// <summary>最近一次重抽开始后的回执截止时间。</summary>
        private System.DateTime rollDeadline;
        /// <summary>自动任务等待目标槽位的原生生成回执。</summary>
        private bool waitingForChange;
        /// <summary>新指令和候选变化在相邻帧复核；空闲时只做低频同步。</summary>
        internal bool NeedsSample
        {
            get
            {
                lock (this)
                    return pending != null || (!waitingForChange &&
                        ((bool?)auto?["running"] == true || (snapshot != null && stableSamples < STABLE_SAMPLE_COUNT)));
            }
        }
        /// <summary>墙钟来源可注入离线测试，不依赖游戏时间或暂停状态。</summary>
        internal Func<System.DateTime> UtcNow { get; set; } = () => System.DateTime.UtcNow;

        /// <summary>离开选人界面时清除请求；保留自动任务的最终原因供查询。</summary>
        internal void Clear()
        {
            lock (this)
            {
                snapshot = pending = null;
                leftScreen = true;
                manualSelection = false;
                stableSamples = 0;
                if ((bool?)auto?["running"] == true) FinishAuto("screen_left");
                waitingForChange = false;
            }
        }

        /// <summary>接收稳定屏幕快照并返回显式或自动生成的重抽命令。</summary>
        internal JObject Update(JObject screen, bool manual = false)
        {
            lock (this)
            {
                if (leftScreen) { auto = null; leftScreen = false; }
                manualSelection = manual;
                bool changed = !JToken.DeepEquals(snapshot?["screen"], screen);
                if (changed)
                {
                    snapshot = new JObject { ["screen"] = screen, ["revision"] = Guid.NewGuid().ToString("N") };
                    pending = null;
                    stableSamples = 0;
                }
                else stableSamples++;

                var choice = pending;
                if (choice != null)
                {
                    pending = null;
                    if ((string)choice["op"] == "reroll")
                    {
                        snapshot = null;
                        stableSamples = 0;
                    }
                    return choice;
                }
                return AdvanceAuto();
            }
        }

        /// <summary>由游戏原生 OnReshuffled 回调报告一次候选生成完成，不在回调中重入 UI。</summary>
        internal void NotifyNativeReshuffle()
        {
            lock (this)
            {
                if (!waitingForChange) return;
                waitingForChange = false;
                stableSamples = 0;
            }
        }

        /// <summary>即使候选尚未生成完整，也能报告当前手动或自动阶段。</summary>
        internal void SetManualSelection(bool manual)
        {
            lock (this) manualSelection = manual;
        }

        /// <summary>候选动画未完成时废弃旧 revision，但保留自动任务及其截止时间。</summary>
        internal void InvalidateSnapshot(bool manual)
        {
            lock (this)
            {
                snapshot = pending = null;
                stableSamples = 0;
                manualSelection = manual;
                if ((bool?)auto?["running"] == true)
                {
                    if (UtcNow() >= autoDeadline) FinishAuto("timeout");
                    else if (waitingForChange && UtcNow() >= rollDeadline) FinishAuto("roll_timeout");
                }
            }
        }

        /// <summary>空参数查询状态；支持 reroll、accept、until 和无 revision 的 stop。</summary>
        internal JObject Request(JObject input)
        {
            switch ((string)input["op"])
            {
                case "dss_read": case "dss_edit": case "cgm_read": case "cgm_validate": case "cgm_apply": case "cgm_open":
                    return optional.Request(input);
            }
            lock (this)
            {
                if ((bool?)auto?["running"] == true && UtcNow() >= autoDeadline) FinishAuto("timeout");
                if (!input.HasValues) return Query();
                McpInput.Only(input, "revision", "op", "slots", "slot", "timeoutSeconds", "criteria");
                if ((string)input["op"] != "until" && input["slot"] != null) throw new ArgumentException("Unexpected slot");
                string op = McpInput.Text(input, "op");
                if (op == "stop")
                {
                    if (input.Count != 1) throw new ArgumentException("stop takes no other fields");
                    if ((bool?)auto?["running"] == true) FinishAuto("stopped");
                    return new JObject { ["queued"] = false, ["auto"] = DescribeAuto() };
                }

                if (op != "reroll" && op != "accept" && op != "until") throw new ArgumentException("Invalid draft operation");
                if (op == "accept")
                {
                    if (input["slots"] != null || input["timeoutSeconds"] != null || input["criteria"] != null)
                        throw new ArgumentException("accept takes only revision and op");
                    if (manualSelection) throw new InvalidOperationException("Manual selection must be confirmed by the player");
                }
                else
                {
                    if (op == "until")
                    {
                        if (input["slots"] != null || input["slot"]?.Type != JTokenType.Integer) throw new ArgumentException("Expected one slot");
                        McpInput.Int(input, "slot", 0, SLOTS - 1);
                    }
                    else ValidateSlots(input["slots"] as JArray);
                    if (op == "reroll" && (input["timeoutSeconds"] != null || input["criteria"] != null))
                        throw new ArgumentException("reroll takes only revision, op and slots");
                }

                if (McpInput.Text(input, "revision") != (string)snapshot?["revision"] || pending != null)
                    throw new InvalidOperationException("Draft changed or unavailable");
                if (stableSamples < STABLE_SAMPLE_COUNT)
                    throw new InvalidOperationException("Draft candidates are still changing");
                if ((bool?)auto?["running"] == true && op != "until")
                    FinishAuto("manual_override");

                if (op == "until")
                {
                    if (input["timeoutSeconds"] == null) throw new ArgumentException("timeoutSeconds is required");
                    int timeoutSeconds = McpInput.Int(input, "timeoutSeconds", 1, MAX_SECONDS);
                    JObject criteria = ValidateCriteria(input["criteria"] as JObject);
                    if ((bool?)auto?["running"] == true) throw new InvalidOperationException("An automatic draft is already running");
                    auto = new JObject { ["running"] = true, ["rolls"] = 0, ["timeoutSeconds"] = timeoutSeconds,
                        ["reason"] = "running", ["slots"] = new JArray((int)input["slot"]), ["criteria"] = criteria };
                    autoDeadline = UtcNow().AddSeconds(timeoutSeconds);
                    waitingForChange = false;
                    var remaining = RemainingSlots();
                    if (remaining.Count == 0) FinishAuto("criteria_met");
                    return new JObject { ["queued"] = true, ["manual"] = manualSelection, ["auto"] = DescribeAuto() };
                }

                pending = (JObject)input.DeepClone();
                return new JObject { ["queued"] = true, ["manual"] = manualSelection, ["auto"] = DescribeAuto() };
            }
        }

        /// <summary>候选稳定后至多返回一次本轮重抽，变更和截止时间阻止动画期间重复点击。</summary>
        private JObject AdvanceAuto()
        {
            if ((bool?)auto?["running"] != true) return null;
            System.DateTime now = UtcNow();
            if (now >= autoDeadline) { FinishAuto("timeout"); return null; }
            if (waitingForChange)
            {
                if (now >= rollDeadline) FinishAuto("roll_timeout");
                return null;
            }
            if (stableSamples < STABLE_SAMPLE_COUNT) return null;

            var remaining = RemainingSlots();
            if (remaining.Count == 0) { FinishAuto("criteria_met"); return null; }
            int rolls = (int)auto["rolls"];
            auto["rolls"] = rolls + 1;
            waitingForChange = true;
            rollDeadline = now.Add(ROLL_TIMEOUT);
            stableSamples = 0;
            snapshot = null;
            return new JObject { ["op"] = "reroll", ["slots"] = new JArray(remaining), ["automatic"] = true };
        }

        /// <summary>查询候选和自动任务状态。</summary>
        private JObject Query()
        {
            var result = new JObject { ["ready"] = snapshot != null && pending == null && stableSamples >= STABLE_SAMPLE_COUNT,
                ["manual"] = manualSelection, ["auto"] = DescribeAuto() };
            var integrations = optional.summary;
            if (integrations != null) result["compatibility"] = integrations.DeepClone();
            if (snapshot != null)
            {
                result["revision"] = snapshot["revision"];
                result["screen"] = snapshot["screen"];
            }
            return result;
        }

        /// <summary>自动任务按公开字段名返回运行进度和可重抽槽位。</summary>
        private JObject DescribeAuto()
        {
            return auto == null
                ? new JObject { ["running"] = false, ["rolls"] = 0, ["timeoutSeconds"] = 0,
                    ["reason"] = "inactive", ["remaining"] = new JArray() }
                : new JObject { ["running"] = auto["running"], ["rolls"] = auto["rolls"],
                    ["timeoutSeconds"] = auto["timeoutSeconds"], ["reason"] = auto["reason"],
                    ["remaining"] = new JArray(RemainingSlots()) };
        }

        /// <summary>记录自动任务终态并清除动画等待。</summary>
        private void FinishAuto(string reason)
        {
            if (auto == null) auto = new JObject { ["rolls"] = 0, ["timeoutSeconds"] = 0 };
            auto["running"] = false;
            auto["reason"] = reason;
            waitingForChange = false;
        }

        /// <summary>计算指定槽位中未同时满足全部条件的集合。</summary>
        private List<int> RemainingSlots()
        {
            var result = new List<int>();
            JObject screen = snapshot == null ? null : snapshot["screen"] as JObject;
            JArray candidates = screen == null ? null : screen["candidates"] as JArray;
            JArray slots = auto == null ? null : auto["slots"] as JArray;
            if (slots == null) return result;
            if (candidates == null)
            {
                result.AddRange(slots.Values<int>());
                return result;
            }
            foreach (int slot in slots.Values<int>())
            {
                var candidate = candidates.OfType<JObject>().FirstOrDefault(c => (int?)c["slot"] == slot);
                if (!Matches(candidate, auto["criteria"] as JObject)) result.Add(slot);
            }
            return result;
        }

        /// <summary>所有已提供条件均为 AND；数组中的要求也必须逐项成立。</summary>
        private static bool Matches(JObject candidate, JObject criteria)
        {
            if (candidate == null || criteria == null) return false;
            var attributes = candidate["attributes"] as JObject;
            if (criteria["minAttributes"] is JObject minimums)
            {
                foreach (var property in minimums.Properties())
                    if (!TryNumber(attributes?[property.Name], out double actual) || actual < (double)property.Value) return false;
            }
            if (criteria["all"] is JArray all && !all.OfType<JObject>().All(child => Matches(candidate, child))) return false;
            if (criteria["any"] is JArray any && !any.OfType<JObject>().Any(child => Matches(candidate, child))) return false;
            if (criteria["not"] is JObject negated && Matches(candidate, negated)) return false;
            var interests = new HashSet<string>(Strings(candidate["interests"]), StringComparer.Ordinal);
            if (criteria["interestCount"] != null && interests.Count != (int)criteria["interestCount"]) return false;
            if (interests.Overlaps(Strings(criteria["excludedInterests"]))) return false;
            foreach (string interest in Strings(criteria["interests"])) if (!interests.Contains(interest)) return false;
            var traits = candidate["traits"] as JArray;
            var traitIds = new HashSet<string>(traits?.OfType<JObject>().Select(t => (string)t["id"]).Where(id => id != null) ?? Enumerable.Empty<string>(), StringComparer.Ordinal);
            foreach (string id in Strings(criteria["requiredTraits"])) if (!traitIds.Contains(id)) return false;
            foreach (string id in Strings(criteria["excludedTraits"])) if (traitIds.Contains(id)) return false;
            var excludedDisabled = new HashSet<string>(Strings(criteria["excludedDisabled"]), StringComparer.Ordinal);
            if (excludedDisabled.Count > 0 && traits != null)
                foreach (JObject trait in traits.OfType<JObject>())
                    foreach (string disabled in Strings(trait["disabled"])) if (excludedDisabled.Contains(disabled)) return false;
            return true;
        }

        /// <summary>验证槽位列表并保留调用顺序。</summary>
        private static void ValidateSlots(JArray slots)
        {
            if (slots == null || slots.Count == 0 || slots.Count > SLOTS ||
                slots.Any(s => s.Type != JTokenType.Integer || !int.TryParse(s.ToString(), out int n) || n < 0 || n >= SLOTS) ||
                slots.Select(s => (int)s).Distinct().Count() != slots.Count)
                throw new ArgumentException("Expected distinct slots 0..2");
        }

        /// <summary>只接受已声明的条件键、有限数值和有界字符串列表。</summary>
        private static JObject ValidateCriteria(JObject input, int depth = 0)
        {
            if (depth > 8) throw new ArgumentException("Expression too deep");
            if (input == null) throw new ArgumentException("criteria must be an object");
            McpInput.Only(input, "all", "any", "not", "interestCount", "minAttributes", "interests", "excludedInterests", "requiredTraits", "excludedTraits", "excludedDisabled");
            var result = new JObject();
            foreach (string op in new[] { "any", "all" })
            {
                if (input[op] == null) continue;
                if (!(input[op] is JArray terms) || terms.Count == 0 || terms.Count > 32)
                    throw new ArgumentException("Expected 1..32 expressions");
                result[op] = new JArray(terms.Select(term => ValidateCriteria(term as JObject, depth + 1)));
            }
            if (input["not"] != null) result["not"] = ValidateCriteria(input["not"] as JObject, depth + 1);
            if (input["interestCount"] != null) result["interestCount"] = McpInput.Int(input, "interestCount", 0, 32);
            bool expression = result.HasValues;
            if (input["minAttributes"] != null)
            {
                if (!(input["minAttributes"] is JObject attributes) || attributes.Count > 32) throw new ArgumentException("minAttributes expects an object with at most 32 entries");
                var copy = new JObject();
                foreach (var property in attributes.Properties())
                {
                    if (!ValidId(property.Name) || !TryNumber(property.Value, out double value)) throw new ArgumentException("Invalid minAttributes entry");
                    copy[property.Name] = value;
                }
                result["minAttributes"] = copy;
            }
            foreach (string key in new[] { "interests", "excludedInterests", "requiredTraits", "excludedTraits", "excludedDisabled" })
                if (input[key] != null) result[key] = new JArray(ValidateStringArray(input[key] as JArray, key));
            bool hasMinimum = result["minAttributes"] is JObject requiredValues && requiredValues.Count > 0;
            bool hasList = new[] { "interests", "excludedInterests", "requiredTraits", "excludedTraits", "excludedDisabled" }
                .Any(key => result[key] is JArray values && values.Count > 0);
            if (!expression && !hasMinimum && !hasList) throw new ArgumentException("criteria must contain at least one condition");
            return result;
        }

        /// <summary>严格限制标签标识符长度和字符。</summary>
        private static bool ValidId(string id) => !string.IsNullOrWhiteSpace(id) && id.Length <= 128 &&
            id.All(c => char.IsLetterOrDigit(c) || c == '_' || c == '-' || c == '.');

        /// <summary>拒绝非数值、NaN 和无穷大。</summary>
        private static bool TryNumber(JToken token, out double value)
        {
            value = 0;
            if (token == null || (token.Type != JTokenType.Integer && token.Type != JTokenType.Float)) return false;
            value = (double)token;
            return !double.IsNaN(value) && !double.IsInfinity(value);
        }

        /// <summary>解析有界、去重且非空的字符串标签列表。</summary>
        private static List<string> ValidateStringArray(JArray values, string name)
        {
            if (values == null || values.Count > 64 || values.Any(v => v.Type != JTokenType.String || !ValidId((string)v)))
                throw new ArgumentException(name + " expects at most 64 valid strings");
            var items = values.Values<string>().ToList();
            if (items.Distinct(StringComparer.Ordinal).Count() != items.Count) throw new ArgumentException(name + " must be unique");
            return items;
        }

        /// <summary>安全读取字符串数组；不可信候选中的缺失值视为空集合。</summary>
        private static IEnumerable<string> Strings(JToken token) => token is JArray array
            ? array.Where(item => item.Type == JTokenType.String).Values<string>() : Enumerable.Empty<string>();
    }
}
