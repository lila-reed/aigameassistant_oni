using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>复盘配置、区域订阅和模拟时钟。只在主线程接收游戏适配器的值类型快照。</summary>
    internal sealed class McpReplay
    {
        internal const int MAX_CYCLES = 6, MAX_CELLS = 64, MAX_SUBSCRIPTIONS = 8;
        private const double EPSILON = 0.0001;
        private const string PREFS = "replay-settings.json";
        internal readonly McpReplayLog log = new McpReplayLog();
        internal bool Crew { get; private set; } = true;
        internal bool Device { get; private set; } = true;
        internal bool Agent { get; private set; } = true;
        internal string Problem { get; private set; }
        private string folder;
        private double previous = -1;

        /// <summary>空管或真空与不存在管段分开表示。原生元素编号仅在发生变化时才转为字符串。</summary>
        internal struct Content
        {
            internal bool present;
            internal bool material;
            internal int element, diseaseIdx, diseaseCount;
            internal int signal, connections;
            internal int[] travelers;
            internal double massKg, temperatureK;
            internal bool Same(Content b) => present == b.present && material == b.material && element == b.element && massKg == b.massKg &&
                temperatureK == b.temperatureK && diseaseIdx == b.diseaseIdx && diseaseCount == b.diseaseCount &&
                signal == b.signal && connections == b.connections && (travelers ?? Array.Empty<int>()).SequenceEqual(b.travelers ?? Array.Empty<int>());
        }

        internal Func<int, int, int, string, Content?> Read;
        internal Func<int, string> Element;
        internal System.Action Changed;
        internal int World;
        internal int Count => subscriptions.Count;

        /// <summary>局部固定区域，坐标使用全局网格。持有上一帧状态，不保留整段历史。</summary>
        private sealed class Trace
        {
            internal string id, group, layer;
            internal bool player;
            internal int world, x, y, width, height;
            internal double interval, seconds, start, next;
            internal Content[] values;
            internal JObject Describe() => JObject.FromObject(new { id, player, group, layer, world, x, y, width, height, interval, seconds, start, until = start + seconds });
            internal bool Same(Trace t) => group == t.group && layer == t.layer && world == t.world && x == t.x && y == t.y &&
                width == t.width && height == t.height && seconds == t.seconds && interval == t.interval && player == t.player;
        }
        private readonly List<Trace> subscriptions = new List<Trace>();
        internal bool Has(string id) => subscriptions.Any(s => s.id == id);
        private JObject Settings() => JObject.FromObject(new { crew = Crew, device = Device, allowAgent = Agent, cycles = log.Cycles });

        /// <summary>本机偏好独立保存。配置异常不会影响原版存档或网络服务。</summary>
        internal void Load(string root)
        {
            folder = root;
            try
            {
                var path = Path.Combine(folder, PREFS);
                if (!File.Exists(path)) return;
                var prefs = JObject.Parse(File.ReadAllText(path));
                log.Cycles = Int(prefs, "cycles", 1, MAX_CYCLES, 2);
                Crew = (bool?)prefs["crew"] ?? true;
                Device = (bool?)prefs["device"] ?? true;
                Agent = (bool?)prefs["allowAgent"] ?? true;
            }
            catch { Problem = "无法读取本机复盘设置"; }
        }

        internal void Open(string saveId, string session, double now)
        {
            subscriptions.Clear();
            previous = -1;
            log.Open(Path.Combine(folder, "replay-v1"), saveId, session, now);
            MarkSettings();
            Changed?.Invoke();
        }

        private void MarkSettings()
        {
            var row = Settings();
            row["event"] = "settings";
            log.Append(log.Now, "meta", row);
        }

        /// <summary>只有本机 UI 可以更改全局设置，撤销授权立即终止助手的订阅。</summary>
        internal void Configure(string key)
        {
            switch (key)
            {
                case "crew": Crew = !Crew; break;
                case "device": Device = !Device; break;
                case "agent":
                    Agent = !Agent;
                    if (!Agent) for (int i = subscriptions.Count - 1; i >= 0; i--) if (!subscriptions[i].player) Stop(i, "revoked");
                    break;
                case "less": log.Cycles = Math.Max(1, log.Cycles - 1); break;
                case "more": log.Cycles = Math.Min(MAX_CYCLES, log.Cycles + 1); break;
                default: throw new ArgumentException("Unknown setting");
            }
            try { File.WriteAllText(Path.Combine(folder, PREFS), Settings().ToString(Formatting.None)); Problem = null; }
            catch { Problem = "复盘设置未能写入磁盘"; }
            log.Trim();
            MarkSettings();
            Changed?.Invoke();
        }

        internal void Close()
        {
            if (log.Session != null)
            {
                while (subscriptions.Count > 0) Stop(subscriptions.Count - 1, "unloaded");
                log.Append(log.Now, "meta", new JObject { ["event"] = "timeline_end" });
            }
            log.Close();
            Changed?.Invoke();
        }

        /// <summary>拒绝 NaN、无穷和数值字符串，避免产生永不过期的订阅。</summary>
        internal static double Number(JObject args, string key, double low, double high, double fallback)
        {
            if (args[key] == null) return fallback;
            if ((args[key].Type == JTokenType.Integer || args[key].Type == JTokenType.Float) &&
                (double)args[key] >= low && (double)args[key] <= high) return (double)args[key];
            throw new ArgumentException(key + " outside " + low + ".." + high);
        }

        internal JObject Query(JObject args)
        {
            if (log.Session == null) throw new InvalidOperationException("Replay not ready");
            if (args.HasValues) return log.Query(args);
            var status = log.Status();
            status["settings"] = Settings();
            status["subscriptions"] = new JArray(subscriptions.Select(s => s.Describe()));
            status["problem"] = Problem;
            return status;
        }

        private void Stop(int index, string reason)
        {
            var s = subscriptions[index];
            log.Append(log.Now, "meta", new JObject { ["event"] = "record_end", ["subscription"] = s.id, ["reason"] = reason });
            subscriptions.RemoveAt(index);
        }

        /// <summary>登记时原子校验所有格并保存基线。定向订阅不能越过玩家的本机开关。</summary>
        internal JObject Record(JObject args, bool player = false)
        {
            if (log.Session == null) throw new InvalidOperationException("Replay not ready");
            string op = Text(args, "op"), id = Text(args, "id");
            if (!Regex.IsMatch(id, @"\A[A-Za-z0-9_-]{1,32}\z") || !player && id.StartsWith("ui-", StringComparison.Ordinal))
                throw new ArgumentException("Use 1..32 ASCII letters, digits, - or _; ui- reserved");
            int index = subscriptions.FindIndex(s => s.id == id);
            if (op == "remove")
            {
                Only(args, "op", "id");
                if (index >= 0) Stop(index, "removed");
                return JObject.FromObject(new { removed = index >= 0, id });
            }
            Only(args, "op", "id", "group", "world", "x", "y", "width", "height", "layer", "seconds", "interval");
            if (op != "add") throw new ArgumentException("Expected add or remove");
            if (!player && !Agent) throw new InvalidOperationException("Player disabled agent recording");
            var t = new Trace
            {
                player = player,
                id = id,
                group = Text(args, "group"),
                world = Int(args, "world", 0, 254),
                x = Int(args, "x", 0, 65535),
                y = Int(args, "y", 0, 65535),
                width = Int(args, "width", 1, 16, 1),
                height = Int(args, "height", 1, 16, 1),
                interval = Number(args, "interval", 0.2, 10, 1),
                seconds = Number(args, "seconds", 1, 1200, 120),
                start = log.Now
            };
            if (t.group == "pipes")
            {
                t.layer = Text(args, "layer");
                if (t.layer != "gas" && t.layer != "liquid" && t.layer != "solid" && t.layer != "logic" && t.layer != "tube")
                    throw new ArgumentException("Expected gas, liquid, solid, logic or tube");
            }
            else if (t.group != "cells" || args["layer"] != null) throw new ArgumentException("Expected cells or pipes with layer");
            if (t.world != World) throw new ArgumentException("Choose active world");
            if (index >= 0)
            {
                if (!subscriptions[index].Same(t)) throw new ArgumentException("Subscription id already in use");
                return new JObject { ["created"] = false, ["subscription"] = subscriptions[index].Describe() };
            }
            if (subscriptions.Count >= MAX_SUBSCRIPTIONS || subscriptions.Sum(s => s.values.Length) + t.width * t.height > MAX_CELLS)
                throw new ArgumentException("Limit: 8 subscriptions / 64 cells in total");
            t.values = new Content[t.width * t.height];
            for (int i = 0; i < t.values.Length; i++)
                t.values[i] = Read(t.world, t.x + i % t.width, t.y + i / t.width, t.layer) ?? throw new ArgumentException("Only visible cells in chosen world");
            t.next = t.start + t.interval;
            subscriptions.Add(t);
            var row = t.Describe(); row["event"] = "record_start"; row["subscription"] = id;
            log.Append(log.Now, "meta", row);
            for (int i = 0; i < t.values.Length; i++) Emit(t, i, "baseline");
            return new JObject { ["created"] = true, ["subscription"] = t.Describe() };
        }

        private void Emit(Trace t, int i, string code)
        {
            var v = t.values[i];
            var row = new JObject { ["event"] = code, ["subscription"] = t.id, ["world"] = t.world, ["x"] = t.x + i % t.width, ["y"] = t.y + i / t.width };
            if (t.layer != null) { row["layer"] = t.layer; row["present"] = v.present; }
            if (v.present)
            {
                if (t.layer == "logic") { row["signal"] = v.signal; row["connections"] = v.connections; }
                else if (t.layer == "tube") { row["structure"] = "TravelTube"; row["connections"] = v.connections; row["duplicantIds"] = new JArray(v.travelers ?? Array.Empty<int>()); }
                else if (t.layer == "solid") { row["connections"] = v.connections; if (v.material) WriteMaterial(row, v); }
                else if (v.material)
                {
                    WriteMaterial(row, v);
                }
            }
            log.Append(log.Now, t.group, row);
        }

        private void WriteMaterial(JObject row, Content value)
        {
            row["element"] = Element(value.element);
            row["massKg"] = value.massKg; row["temperatureK"] = value.temperatureK;
            row["diseaseCount"] = value.diseaseCount;
            if (value.diseaseCount > 0) row["diseaseIdx"] = value.diseaseIdx;
        }

        /// <summary>按经过的游戏秒检测变化，暂停时不产生重复记录。区域变为不可见后停止，避免泄露地图。</summary>
        internal void Tick(double time)
        {
            if (time == previous || log.Session == null) return;
            previous = time;
            log.Tick(time);
            for (int j = subscriptions.Count - 1; j >= 0; j--)
            {
                var t = subscriptions[j];
                if (time >= t.start + t.seconds - EPSILON) { Stop(j, "expired"); continue; }
                if (time + EPSILON < t.next) continue;
                t.next += Math.Max(1, Math.Floor((time + EPSILON - t.next) / t.interval) + 1) * t.interval;
                for (int i = 0; i < t.values.Length; i++)
                {
                    var now = Read(t.world, t.x + i % t.width, t.y + i / t.width, t.layer);
                    if (!now.HasValue) { Stop(j, "hidden"); break; }
                    if (t.values[i].Same(now.Value)) continue;
                    t.values[i] = now.Value;
                    Emit(t, i, "changed");
                }
            }
        }
    }
}
