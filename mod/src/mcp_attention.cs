using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>只处理可验证的游戏事实，模型不能更改玩家选择。所有读写都在主线程进行。</summary>
    internal sealed class McpAttention
    {
        /// <summary>优先级越小越紧急。只有第一级的存活风险允许触发本地暂停。</summary>
        internal sealed class Rule
        {
            internal readonly string type, label;
            internal readonly int priority;
            internal readonly bool initial;
            internal Rule(string type, string label, int priority, bool initial = true)
            {
                this.type = type;
                this.label = label;
                this.priority = priority;
                this.initial = initial;
            }
        }

        internal static readonly Rule[] Catalog = {
            new Rule("suffocating", "窒息", 1), new Rule("starving", "濒临饿死", 1),
            new Rule("health_critical", "生命垂危", 1), new Rule("scalding", "严重烫伤", 1),
            new Rule("death", "复制人死亡", 1), new Rule("trapped", "复制人被困", 2),
            new Rule("high_stress", "高压力", 2),
            new Rule("low_food", "食物短缺", 2), new Rule("power_overload", "电路过载", 2),
            new Rule("building_damage", "建筑受损", 2),
            new Rule("meteor_shower", "流星雨", 2, false),
            new Rule("building_buried", "建筑掩埋", 2), new Rule("building_flooded", "建筑淹没", 2),
            new Rule("bionic_power_critical", "仿生复制人电力危急", 2),
            new Rule("toilets_insufficient", "厕所不够用", 2), new Rule("beds_insufficient", "床位不足", 2, false),
            new Rule("rocket_in_orbit", "有环轨火箭", 3, false), new Rule("duplicant_sick", "复制人生病", 2),
            new Rule("print_ready", "打印舱就绪", 3), new Rule("geyser_found", "发现间歇泉", 3),
            new Rule("research_complete", "研究完成", 3), new Rule("idle", "工作时持续空闲", 3),
            new Rule("skill_point", "技能点可用", 4, false), new Rule("geyser_analyzed", "间歇泉分析完成", 4, false)
        };
        internal static readonly string[] Modes = { "standby", "assist", "takeover", "training" };
        private static readonly HashSet<string> AvailableModes = new HashSet<string> { "standby", "assist", "training" };
        private static readonly Dictionary<string, Rule> ByType = Catalog.ToDictionary(r => r.type);
        private const int HOST_TIMEOUT = 15, OFFER_TIMEOUT = 180;
        private const int OFFER_ACTION_LIMIT = 8;
        private readonly McpBridge bridge;
        private readonly Dictionary<string, JObject> incidents = new Dictionary<string, JObject>();
        private readonly HashSet<string> detected = new HashSet<string>();
        private readonly HashSet<string> enabled = new HashSet<string>(Catalog.Where(r => r.initial).Select(r => r.type));
        private readonly Stopwatch heartbeat = new Stopwatch(), offered = new Stopwatch(), modeRequested = new Stopwatch();
        private string file, boundId, host;
        private string modeRequestId, requestedMode;
        private readonly Stopwatch platformContact = new Stopwatch();
        private bool platformAi, platformDeveloper, trainingOfflineNotified, platformBusy;
        private bool developerParticipation = false;
        private int revision;
        private bool pausedByRisk;
        internal int PlayerEpoch { get; private set; }
        internal string Mode { get; private set; } = "standby";
        internal string RequestedMode => requestedMode;
        internal string ModeRequestId => modeRequestId;
        internal bool PlatformOnline => platformContact.IsRunning && platformContact.Elapsed.TotalSeconds < HOST_TIMEOUT;
        internal bool DeveloperParticipation => developerParticipation;
        internal bool TrainingReady => PlatformOnline && platformAi && (!developerParticipation || platformDeveloper);
        /// <summary>平台忙碌状态与本地任务状态栏共同保护模式切换。</summary>
        internal bool Busy => platformBusy || bridge.activity.TaskActive;
        internal bool Emergency { get; private set; }
        internal string Error { get; private set; }
        internal JObject Offer { get; private set; }
        internal bool Online => heartbeat.IsRunning && heartbeat.Elapsed.TotalSeconds < HOST_TIMEOUT;
        internal bool Enabled(string type) => enabled.Contains(type);
        internal static bool ModeAvailable(string mode) => AvailableModes.Contains(mode);
        internal bool Active(string type) => incidents.Values.Any(v => (string)v["type"] == type);
        internal int Count => incidents.Count;

        internal McpAttention(McpBridge bridge) { this.bridge = bridge; }

        /// <summary>事件与紧急暂停沿用本机配置。模式由平台按存档提供。</summary>
        internal void Load(string folder)
        {
            file = Path.Combine(folder, "assistant-events.json");
            if (!File.Exists(file)) return;
            try
            {
                var value = JObject.Parse(File.ReadAllText(file));
                if (value["enabled"] is JObject options)
                    foreach (var rule in Catalog)
                        if (options[rule.type]?.Type == JTokenType.Boolean) Set(rule.type, (bool)options[rule.type]);
                Emergency = value["emergency"]?.Type == JTokenType.Boolean && (bool)value["emergency"];
            }
            catch { Error = "无法读取事件设置，请重新选择"; }
        }

        private void Save()
        {
            if (file == null) return;
            try
            {
                var temp = file + ".tmp";
                var options = Catalog.ToDictionary(r => r.type, r => Enabled(r.type));
                File.WriteAllText(temp, JObject.FromObject(new { enabled = options, emergency = Emergency }).ToString());
                if (File.Exists(file)) File.Replace(temp, file, null);
                else File.Move(temp, file);
                Error = null;
            }
            catch { Error = "设置仅本次生效，写入失败"; }
        }

        internal void Clear()
        {
            incidents.Clear();
            detected.Clear();
            Mode = "standby";
            modeRequestId = requestedMode = null;
            modeRequested.Reset();
            platformContact.Reset();
            platformAi = platformDeveloper = trainingOfflineNotified = false;
            developerParticipation = false;
            platformBusy = false;
            boundId = host = null;
            heartbeat.Reset();
            Offer = null;
            pausedByRisk = false;
            PlayerEpoch = 0;
            revision++;
        }

        private void Bind()
        {
            if (boundId == bridge.identity.SaveId) return;
            Clear();
            boundId = bridge.identity.SaveId;
            if (boundId != null) Mode = "standby";
        }

        private void Set(string type, bool on)
        {
            if (on) enabled.Add(type);
            else enabled.Remove(type);
        }

        /// <summary>训练缺少收件方时通知玩家，已有审批弹窗优先。</summary>
        private bool NotifyTrainingUnavailable()
        {
            Error = developerParticipation ? "训练需要助手和开发者同时在线。请连接助手并开启开发者监听。" : "训练需要助手在线。请连接助手。";
            if (bridge.ui != null)
            {
                try { return (bool?)bridge.ui("platform_alert", new JObject { ["text"] = Error })["shown"] == true; }
                catch (Exception) { /* UI 不可用时仍在值守面板显示错误。 */ }
            }
            return false;
        }

        /// <summary>本机点击模式仅提出请求，等待平台确认。</summary>
        internal void Configure(string key)
        {
            Bind();
            if (Modes.Contains(key))
            {
                if (!ModeAvailable(key))
                {
                    Error = "该模式建设中，暂不可用";
                    return;
                }
                if (Mode == key && modeRequestId == null) return;
                if (Mode != "takeover" && Busy)
                {
                    Error = "AI 助理会话仍在进行，结束并经平台确认后才能切换工作模式";
                    if (bridge.ui != null)
                    {
                        try { bridge.ui("platform_alert", new JObject { ["text"] = Error }); }
                        catch (Exception) { /* 状态面板仍会显示拒绝原因。 */ }
                    }
                    return;
                }
                if (key == "training" && !TrainingReady) { NotifyTrainingUnavailable(); return; }
                if (!PlatformOnline) { Error = "平台未连接，无法切换模式"; return; }
                if (Mode == key && modeRequestId == null) return;
                modeRequestId = Guid.NewGuid().ToString("N");
                requestedMode = key;
                modeRequested.Restart();
                Error = "正在等待平台确认模式…";
                bridge.events.Publish("assistant_settings", JObject.FromObject(new { session = bridge.identity.Session, mode = Mode, request = new { id = modeRequestId, mode = requestedMode } }));
                return;
            }
            else if (key == "emergency") Emergency = !Emergency;
            else if (ByType.ContainsKey(key))
            {
                Set(key, !Enabled(key));
                if (!Enabled(key))
                    foreach (var item in incidents.Where(pair => (string)pair.Value["type"] == key).ToArray()) Resolve(item.Key);
            }
            else throw new ArgumentException("Unknown event setting");
            Offer = null;
            revision++;
            Save();
            bridge.events.Publish("assistant_settings", JObject.FromObject(new { session = bridge.identity.Session, mode = Mode, revision, key }));
        }

        /// <summary>例如玩家按暂停键，之前取得的模拟控制权立即过期。</summary>
        internal void Released() { pausedByRisk = false; }

        internal void PlayerControl()
        {
            PlayerEpoch++;
            Offer = null;
            pausedByRisk = false;
            bridge.events.Publish("player_control", JObject.FromObject(new { session = bridge.identity.Session, playerEpoch = PlayerEpoch }));
        }

        internal void BeginSample()
        {
            Bind();
            detected.Clear();
            if (!PlatformOnline) platformAi = platformDeveloper = false;
            if (modeRequestId != null && modeRequested.Elapsed.TotalSeconds >= HOST_TIMEOUT)
            {
                modeRequestId = requestedMode = null;
                modeRequested.Reset();
                Error = "模式请求已超时，请重新选择";
            }
            if (!TrainingReady && Mode == "training")
            {
                if (!trainingOfflineNotified)
                {
                    Error = "训练已失去平台连接，派单和操作已阻止";
                    if (NotifyTrainingUnavailable())
                    {
                        trainingOfflineNotified = true;
                        bridge.events.Publish("assistant_offline", new JObject { ["session"] = bridge.identity.Session, ["mode"] = Mode });
                    }
                }
            }
            if (host != null && !Online)
            {
                host = null;
                Offer = null;
                bridge.activity.Record("值守连接中断", "重连后将重新核实现场");
                if (Mode != "standby") bridge.Send("external", "值守连接已中断。重连后会先核实存档与现场。");
                bridge.events.Publish("assistant_offline", new JObject { ["session"] = bridge.identity.Session });
            }
        }

        /// <summary>同一条件持续出现只更新数据，不重复上报。升级到另一类风险时产生独立事件。</summary>
        internal void Observe(string type, string subject, string summary, JObject data)
        {
            if (!Enabled(type) || !ByType.TryGetValue(type, out var rule)) return;
            string key = type + "/" + subject;
            detected.Add(key);
            if (incidents.TryGetValue(key, out var previous))
            {
                previous["summary"] = summary;
                previous["data"] = data;
                return;
            }
            var incident = JObject.FromObject(new
            {
                id = Guid.NewGuid().ToString("N"),
                type,
                subject,
                rule.priority,
                summary,
                data,
                session = bridge.identity.Session
            });
            incidents.Add(key, incident);
            bridge.events.Publish("incident", (JObject)incident.DeepClone());
        }

        private void Resolve(string key)
        {
            var item = incidents[key];
            incidents.Remove(key);
            bridge.events.Publish("incident_resolved", new JObject { ["id"] = (string)item["id"], ["session"] = bridge.identity.Session });
        }

        /// <summary>紧急暂停只在风险新出现时执行一次，玩家主动恢复后不反复抢控制权。</summary>
        internal void EndSample(IMcpGame game, bool complete)
        {
            if (complete) foreach (var key in incidents.Keys.Where(k => !detected.Contains(k)).ToArray()) Resolve(key);
            var critical = incidents.Values.FirstOrDefault(v => (int)v["priority"] == 1 && v["paused"] == null);
            if (Emergency && critical != null)
            {
                var status = game.Read(new JObject { ["group"] = "status" });
                if (!(bool)status["paused"])
                {
                    pausedByRisk = (bool)game.Execute("pause", new JObject())["paused"];
                    if (pausedByRisk)
                    {
                        string reason = (string)critical["summary"];
                        bridge.activity.Record("紧急暂停", reason);
                        game.ShowPauseReason(reason);
                    }
                }
                foreach (var v in incidents.Values.Where(v => (int)v["priority"] == 1)) v["paused"] = true;
            }
            if (Offer != null && (offered.Elapsed.TotalSeconds >= OFFER_TIMEOUT || !Related(Offer["incidents"]))) Offer = null;
        }

        private bool Related(JToken ids) => ids is JArray list && list.Count > 0 && list.Count <= 32 &&
            list.All(id => id.Type == JTokenType.String && incidents.Values.Any(v => (string)v["id"] == (string)id));

        /// <summary>只批准同一次建议。游戏消息、模型文本不能充当批准。</summary>
        internal void Decide(bool accepted)
        {
            if (!Online || Offer == null || Mode != "assist" || offered.Elapsed.TotalSeconds >= OFFER_TIMEOUT ||
                (string)Offer["state"] != "waiting" || !Related(Offer["incidents"])) return;
            Offer["state"] = accepted ? "approved" : "rejected";
            bridge.events.Publish("assistant_decision", (JObject)Offer.DeepClone());
            bridge.activity.Record(accepted ? "已同意代办" : "已拒绝代办");
        }

        private void CheckSession(JObject args)
        {
            string session = Text(args, "session"), saveId = Text(args, "saveId");
            if (String.IsNullOrEmpty(bridge.identity.SaveId) ||
                !System.Text.RegularExpressions.Regex.IsMatch(session, "^[0-9a-f]{32}$") ||
                !System.Text.RegularExpressions.Regex.IsMatch(saveId, "^[0-9a-f]{32}$") ||
                session != bridge.identity.Session || saveId != bridge.identity.SaveId)
                throw new InvalidOperationException("Colony changed");
        }

        /// <summary>接受按当前存档会话绑定的平台权威状态和静默补齐消息。</summary>
        internal JObject ApplyPlatform(JObject args)
        {
            Bind();
            Only(args, "session", "saveId", "mode", "ai", "developer", "developerParticipation", "busy", "ack", "messages", "migrated");
            string session = Text(args, "session"), saveId = Text(args, "saveId");
            if (!System.Text.RegularExpressions.Regex.IsMatch(session, "^[0-9a-f]{32}$") ||
                !System.Text.RegularExpressions.Regex.IsMatch(saveId, "^[0-9a-f]{32}$"))
                throw new ArgumentException("session and saveId must be 32 character ids");
            CheckSession(args);
            string requestedPlatformMode = Text(args, "mode");
            if (!Modes.Contains(requestedPlatformMode)) throw new ArgumentException("Invalid platform mode");
            if (args["ai"]?.Type != JTokenType.Boolean || args["developer"]?.Type != JTokenType.Boolean)
                throw new ArgumentException("ai and developer must be boolean");
            if (args["developerParticipation"] != null && args["developerParticipation"].Type != JTokenType.Boolean)
                throw new ArgumentException("developerParticipation must be boolean");
            if (args["busy"] != null && args["busy"].Type != JTokenType.Boolean)
                throw new ArgumentException("busy must be boolean");
            string ack = args["ack"] == null ? null : Text(args, "ack");
            if (ack != null && !System.Text.RegularExpressions.Regex.IsMatch(ack, "^[0-9a-f]{32}$")) throw new ArgumentException("Invalid request acknowledgment");
            if (args["messages"] != null && !(args["messages"] is JArray)) throw new ArgumentException("messages must be an array");
            if (args["migrated"] != null && args["migrated"].Type != JTokenType.Boolean) throw new ArgumentException("migrated must be boolean");
            // 接管在本版本不可用。旧平台同步仍接受该值，但只允许回到待机。
            string mode = ModeAvailable(requestedPlatformMode) ? requestedPlatformMode : "standby";
            bool changed = Mode != mode;
            Mode = mode;
            if (requestedPlatformMode != mode)
            {
                modeRequestId = requestedMode = null;
                modeRequested.Reset();
                Error = "接管模式建设中，已保持待机";
            }
            platformAi = (bool)args["ai"];
            platformDeveloper = (bool)args["developer"];
            developerParticipation = (bool?)args["developerParticipation"] ?? false;
            platformBusy = (bool?)args["busy"] == true;
            platformContact.Restart();
            Error = mode == "training" && (!(bool)args["ai"] || (developerParticipation && !(bool)args["developer"]))
                ? developerParticipation ? "训练需要 AI 与开发者同时在线，派单和操作已阻止" : "训练需要 AI 在线，派单和操作已阻止"
                : requestedPlatformMode == mode ? null : "接管模式建设中，已保持待机";
            if (TrainingReady && Mode == "training") trainingOfflineNotified = false;
            if (changed) { revision++; Offer = null; }
            if (ack != null && ack == modeRequestId)
            {
                modeRequestId = requestedMode = null;
                modeRequested.Reset();
                if (Mode != "training" || TrainingReady) Error = null;
            }
            var incoming = args["messages"] as JArray;
            if (incoming != null)
            {
                if (incoming.Count > 20) throw new ArgumentException("At most 20 messages per platform update");
                foreach (var row in incoming.OfType<JObject>().OrderBy(row => DateTimeOffset.Parse(Text(row, "utc")).UtcDateTime))
                {
                    Only(row, "id", "source", "utc", "text", "channel", "sender", "taskId", "kind");
                    string id = Text(row, "id");
                    if (!System.Text.RegularExpressions.Regex.IsMatch(id, "^[0-9a-f]{32}$")) throw new ArgumentException("Invalid message id");
                    string source = Text(row, "source");
                    string channel = row["channel"]?.Type == JTokenType.String ? (string)row["channel"] : "player-ai";
                    string sender = row["sender"]?.Type == JTokenType.String ? (string)row["sender"] : source == "game" ? "player" : "assistant";
                    string kind = row["kind"]?.Type == JTokenType.String ? (string)row["kind"] : "chat";
                    if (source != "game" && source != "external" && source != "host") throw new ArgumentException("Invalid message source");
                    if (!new[] { "player-ai", "player-dev", "ai-dev", "group", "dispatch" }.Contains(channel) ||
                        !new[] { "player", "assistant", "developer" }.Contains(sender) ||
                        !new[] { "chat", "assignment", "report", "feedback" }.Contains(kind)) throw new ArgumentException("Invalid message channel metadata");
                    DateTimeOffset utc;
                    if (!DateTimeOffset.TryParse(Text(row, "utc"), out utc)) throw new ArgumentException("Invalid message utc");
                    string taskId = row["taskId"] == null ? null : Text(row, "taskId");
                    if (taskId != null && !Guid.TryParseExact(taskId, "D", out _)) throw new ArgumentException("Invalid message task id");
                    if ((kind == "assignment" || kind == "report" || kind == "feedback") && (channel != "dispatch" || taskId == null))
                        throw new ArgumentException("Invalid dispatch message");
                    if (Mode == "training" && !developerParticipation && channel != "player-ai" && channel != "dispatch")
                        continue;
                    bridge.chat.Add(source, McpChat.Validate(row["text"]), channel, sender, taskId, kind, id, utc);
                }
            }
            if ((bool?)args["migrated"] == true) bridge.chat.MarkMigrated();
            var result = new JObject { ["session"] = bridge.identity.Session, ["saveId"] = bridge.identity.SaveId,
                ["mode"] = Mode, ["chatRevision"] = bridge.chat.Revision };
            if (modeRequestId != null) result["request"] = new JObject { ["id"] = modeRequestId, ["mode"] = requestedMode };
            return result;
        }

        /// <summary>在真正下单的主线程再核对权限，避免网络中途切档、换模式或玩家暂停。</summary>
        internal void Guard(JObject guard, JArray actions = null)
        {
            Bind();
            Only(guard, "session", "saveId", "revision", "playerEpoch", "host", "offer", "incidents", "world", "training", "dispatch");
            CheckSession(guard);
            if (Int(guard, "playerEpoch", 0, int.MaxValue) != PlayerEpoch) throw new InvalidOperationException("Player took control");
            if (guard["host"] == null)
            {
                if ((bool?)guard["dispatch"] == true && (Mode != "assist" || Int(guard, "revision", 0, int.MaxValue) != revision))
                    throw new InvalidOperationException("Dispatch requires current assist mode");
                if (Mode == "training" && !TrainingReady) throw new InvalidOperationException("Training is offline; operations are blocked");
                if ((bool?)guard["training"] == true && (Mode != "training" || Int(guard, "revision", 0, int.MaxValue) != revision))
                    throw new InvalidOperationException("Training mode changed");
                return; // 玩家手动委托，仍须核对读档和暂停。
            }
            if (Mode == "training") throw new InvalidOperationException("Training mode blocks automatic duty");
            if (String.IsNullOrEmpty(boundId) || !Online || Text(guard, "host") != host || Int(guard, "revision", 0, int.MaxValue) != revision || Mode == "standby")
                throw new InvalidOperationException("Assistant permission changed");
            if (incidents.Values.Any(v => (int)v["priority"] == 1 && !(guard["incidents"] is JArray ids && ids.Any(id => (string)id == (string)v["id"]))))
                throw new InvalidOperationException("New critical event");
            if (guard["incidents"] != null && !Related(guard["incidents"])) throw new InvalidOperationException("Incident expired");
            if (Mode == "assist")
            {
                if (Offer == null || (string)Offer["state"] != "approved" || actions == null ||
                    offered.Elapsed.TotalSeconds >= OFFER_TIMEOUT || Text(guard, "offer") != (string)Offer["id"] ||
                    !JToken.DeepEquals(guard["incidents"], Offer["incidents"]) || !JToken.DeepEquals(actions, Offer["actions"]))
                    throw new InvalidOperationException("Approval expired or actions changed");
                // 在执行之前消耗批准。部分失败或请求超时也不允许改用另一 requestId 重放。
                Offer = null;
            }
        }

        /// <summary>宿主心跳和建议投递。此接口不接受模式切换和批准。</summary>
        internal JObject Command(JObject args, IMcpGame game)
        {
            Bind();
            Only(args, "host", "session", "saveId", "op", "text", "id", "incidents", "revision", "actions");
            string op = args["op"] == null ? "state" : Text(args, "op");
            if (op != "state")
            {
                CheckSession(args);
                string lease = Text(args, "host");
                if (Online && host != lease) throw new InvalidOperationException("Another host is active");
                if (op == "pulse")
                {
                    if (host != lease || !Online)
                    {
                        Offer = null;
                        bridge.activity.Record("值守已连接", "已核对存档");
                    }
                    host = lease;
                    heartbeat.Restart();
                }
                else
                {
                    if (lease != host || !Online) throw new InvalidOperationException("Host offline");
                    if (op == "stop") { host = null; heartbeat.Reset(); Offer = null; }
                    else if (op == "clear")
                    {
                        if (Offer != null && (string)Offer["id"] == Text(args, "id")) Offer = null;
                    }
                    else if (op == "notice" || op == "offer")
                    {
                        string message = McpChat.Validate(args["text"]);
                        if (op == "offer")
                        {
                            if (Mode != "assist" || Int(args, "revision", 0, int.MaxValue) != revision || Offer != null || !Related(args["incidents"]))
                                throw new InvalidOperationException("Stale suggestion");
                            // 由游戏从即将核对的原参数生成正文，避免建议只展示了操作摘要。
                            var actions = List(args, "actions", OFFER_ACTION_LIMIT);
                            message = McpChat.Validate(message + "\n待批准的操作\n" + actions.ToString(Newtonsoft.Json.Formatting.None));
                            Offer = new JObject
                            {
                                ["id"] = Text(args, "id"),
                                ["state"] = "waiting",
                                ["text"] = message,
                                ["actions"] = actions.DeepClone(),
                                ["incidents"] = args["incidents"].DeepClone(),
                                ["session"] = bridge.identity.Session
                            };
                            offered.Restart();
                        }
                        bridge.Send("external", message);
                    }
                    else throw new ArgumentException("Invalid host command");
                }
            }
            var clock = game.Read(new JObject { ["group"] = "status" });
            return JObject.FromObject(new
            {
                saveId = bridge.identity.SaveId,
                session = bridge.identity.Session,
                mode = Mode,
                busy = Busy,
                taskActive = bridge.activity.TaskActive,
                revision,
                cycle = clock["cycle"],
                world = clock["activeWorld"],
                paused = clock["paused"],
                speed = clock["speed"],
                timeSeconds = clock["timeSeconds"],
                playerEpoch = PlayerEpoch,
                emergency = Emergency,
                emergencyPaused = pausedByRisk && (bool)clock["paused"],
                online = Online,
                offer = Offer,
                active = incidents.Values.OrderBy(v => (int)v["priority"]).Take(64),
                rules = op == "state" ? Catalog.Select(r => new { r.type, r.label, r.priority, enabled = Enabled(r.type) }).ToArray() : null
            });
        }
    }
}

