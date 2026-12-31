using System.IO;
using System.Linq;
using System;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>无会话 MCP 子集，提供状态查询与继续游戏。</summary>
    internal static class McpProtocol
    {
        /// <summary>宿主用此版本识别可用的桥接操作。</summary>
        internal const string MOD_VERSION = "0.55.0";
        /// <summary>仅本机开发宿主可调用原生开局选择。</summary>
        private const string DRAFT = "oni_starting_crew";
        internal const string NEW = "oni_new_game";
        internal const string NAMED = "oni_load_colony";
        internal const string QUIT = "oni_quit";
        /// <summary>暂停当前存档。</summary>
        internal const string PAUSE = "oni_pause";
        /// <summary>加载最近存档。</summary>
        internal const string LOAD = "oni_load_latest";
        /// <summary>只读状态工具。</summary>
        private const string TOOL = "oni_get_status";
        /// <summary>首选协议版本。</summary>
        private const string VERSION = "2025-11-25";
        /// <summary>兼容支持结构化工具结果的旧客户端。</summary>
        private const string PREVIOUS = "2025-06-18";
        /// <summary>JSON-RPC 信封版本。</summary>
        private const string RPC = "2.0";

        /// <summary>检查客户端协商的版本。</summary>
        public static bool Supports(string version) => version == VERSION || version == PREVIOUS;

        /// <summary>用于 MCP 工具发现的输入约束。游戏动态参数由 oni_catalog 给出。</summary>
        private static readonly string[] EXTENSIONS = { "oni_catalog", "oni_query", "oni_history", "oni_record", "oni_execute", "oni_watch", "oni_watches", "oni_unwatch", "oni_events",
            "oni_rollback","oni_assist", "oni_platform", "oni_messages", "oni_send_message", "oni_training", "oni_task_status", "oni_ui", "oni_test_reply", "oni_screenshot", "oni_alert", "oni_test_confirm", "oni_stock_monitor", "oni_blueprint", "oni_test_blueprint" };

        /// <summary>构造扩展工具的输入描述。</summary>
        private static object Extended(string name, string description, string properties, params string[] required) => new
        {
            name, description,
            inputSchema = new { type = "object", properties = JObject.Parse(properties), required, additionalProperties = false },
            annotations = new { readOnlyHint = name == "oni_blueprint" || name == "oni_catalog" || name == "oni_query" || name == "oni_history" || name == "oni_watches" || name == "oni_events" || name == "oni_messages", destructiveHint = name == "oni_execute" || name == "oni_rollback", openWorldHint = false }
        };

        /// <summary>控制与事件工具要求本地令牌。</summary>
        private static bool NeedsToken(string name) => name != "oni_catalog" && name != "oni_query";

        /// <summary>无参数的基础工具。</summary>
        private static object Tool(string name, string description) => new
        {
            name, description,
            inputSchema = new { type = "object", properties = new { }, additionalProperties = false },
            annotations = new { readOnlyHint = name == TOOL, destructiveHint = name == QUIT, openWorldHint = false }
        };

        /// <summary>统一构造协议层错误。</summary>
        private static JObject Error(JToken id, int code, string message) => new JObject
        {
            ["jsonrpc"] = RPC, ["id"] = id,
            ["error"] = new JObject { ["code"] = code, ["message"] = message }
        };

        /// <summary>读取单条消息，限制 JSON 深度并保留日期形字符串 ID。</summary>
        public static JObject Handle(string body, Status status, McpLoad load, bool authorized, McpBridge bridge)
        {
            JToken message;
            try
            {
                using (var reader = new JsonTextReader(new StringReader(body))
                    { MaxDepth = 32, DateParseHandling = DateParseHandling.None })
                {
                    message = JToken.ReadFrom(reader);
                    if (reader.Read()) return Error(null, -32700, "Trailing JSON");
                }
            }
            catch (JsonException)
            {
                return Error(null, -32700, "Parse error");
            }

            var request = message as JObject;
            var id = request?["id"];
            if (request?["jsonrpc"]?.Type != JTokenType.String || (string)request["jsonrpc"] != RPC ||
                request["method"]?.Type != JTokenType.String ||
                (id != null && id.Type != JTokenType.String && id.Type != JTokenType.Integer))
                return Error(null, -32600, "Invalid request");
            if (id == null) return null; // 通知无响应体。
            var parameters = request["params"] ?? new JObject();
            if (!(parameters is JObject)) return Error(id, -32602, "Expected object params");

            JObject result;
            switch ((string)request["method"])
            {
                case "initialize":
                    if (parameters["protocolVersion"]?.Type != JTokenType.String)
                        return Error(id, -32602, "Missing protocolVersion");
                    string version = (string)parameters["protocolVersion"];
                    result = JObject.FromObject(new
                    {
                        protocolVersion = Supports(version) ? version : VERSION,
                        capabilities = new { tools = new { listChanged = false } },
                        serverInfo = new { name = "lila-oni-mcp", version = MOD_VERSION }
                    });
                    break;
                case "ping":
                    result = new JObject();
                    break;
                case "tools/list":
                    result = JObject.FromObject(new
                    {
                        tools = new[] {
                            Tool(TOOL, "Read colony state and lifecycle fields: phase, focused, bootId, modVersion, session, optional saveId; phase=draft means native starting-crew selection. While playing, newColony is always boolean."),
                            Tool(LOAD, "Resume latest compatible save from the main menu."),
                            Extended(NEW, "Local operator only. Start a new colony from the main menu.",
                                "{difficulty:{enum:['survival','no_sweat']},world:{enum:['terra','cgm']},draft:{type:'boolean'}}", "difficulty"),
                            Extended(DRAFT, "Inspect the native starting crew, reroll selected slots, or use until with one slot, revision, timeoutSeconds and recursive criteria (all/any/not, sibling fields AND). Optional adapters require args. Read compatibility before use. Player confirms the exact CGM proposal and launches manually.",
                                "{op:{enum:['reroll','accept','until','stop','dss_read','dss_edit','cgm_read','cgm_validate','cgm_apply','cgm_open']},args:{type:'object'},revision:{type:'string'},slots:{type:'array',minItems:1,maxItems:3,uniqueItems:true,items:{type:'integer',minimum:0,maximum:2}},slot:{type:'integer',minimum:0,maximum:2},timeoutSeconds:{type:'integer',minimum:1,maximum:600},criteria:{type:'object',properties:{all:{type:'array',items:{type:'object'}},any:{type:'array',items:{type:'object'}},not:{type:'object'},interestCount:{type:'integer'},excludedInterests:{type:'array',items:{type:'string'}},minAttributes:{type:'object',additionalProperties:{type:'number'}},interests:{type:'array',items:{type:'string'}},requiredTraits:{type:'array',items:{type:'string'}},excludedTraits:{type:'array',items:{type:'string'}},excludedDisabled:{type:'array',items:{type:'string'}}}}}"),
                            Extended(NAMED, "Local operator only. Load an exact, unique compatible save basename from the menu.",
                                "{name:{type:'string'}}", "name"),
                            Tool(PAUSE, "Pause the loaded game. Verify paused via oni_get_status."),
                            Tool(QUIT, "Save and quit the active game, or exit the main menu. Requires local control token."),
                            Extended("oni_catalog", "List supported query groups, actions, argument formats and registered mod providers.", "{}"),
                            Extended("oni_query", "Read groups in order. Each query needs group. See oni_catalog for pagination, map and provider options.",
                                "{queries:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:{group:{type:'string'}},required:['group']}}}", "queries"),
                            Extended("oni_history", "Local replay. Empty arguments list coverage, settings, timelines and subscriptions. Supply group to read newest first. Page with nextBefore even if rows is empty. Times are simulation seconds. Requires X-ONI-Control.",
                                "{group:{enum:['crew','device','cells','pipes','meta','all']},session:{type:'string'},event:{type:'string'},dupeId:{type:'integer'},deviceId:{type:'integer'},choreId:{type:'integer'},chore:{type:'string'},prefab:{type:'string'},subscription:{type:'string'},world:{type:'integer'},x:{type:'integer'},y:{type:'integer'},lastSeconds:{type:'number',minimum:0},since:{type:'number',minimum:0},until:{type:'number',minimum:0},limit:{type:'integer',minimum:1,maximum:40},before:{type:'integer',minimum:1}}"),
                            Extended("oni_record", "Start or remove a bounded recording of revealed cells or pipes in the active world. Max 8 regions, 64 cells total. Pipe layer required. Requires X-ONI-Control.",
                                "{guard:{type:'object'},op:{enum:['add','remove']},id:{type:'string',pattern:'^[A-Za-z0-9_-]{1,32}$'},group:{enum:['pipes','cells']},world:{type:'integer'},x:{type:'integer'},y:{type:'integer'},width:{type:'integer',minimum:1,maximum:16},height:{type:'integer',minimum:1,maximum:16},layer:{enum:['liquid','gas','tube','solid','logic']},seconds:{type:'number',minimum:1,maximum:1200},interval:{type:'number',minimum:0.2,maximum:10}}","op","id"),
                            Extended("oni_execute", "Execute ordered actions, stop on error. Use a unique requestId, reuse ONLY for identical retries. Requires X-ONI-Control.",
                                "{guard:{type:'object'},requestId:{type:'string'},actions:{type:'array',minItems:1,maxItems:16,items:{type:'object',properties:{action:{type:'string'},args:{type:'object'}},required:['action']}}}", "requestId", "actions"),
                            Extended("oni_watch", "Watch one query on rising edge, e.g. path items.0.massKg. Automatic action optional. Requires X-ONI-Control.",
                                "{guard:{type:'object'},id:{type:'string'},query:{type:'object'},path:{type:'string'},op:{enum:['lt','lte','eq','ne','gte','gt']},value:{},action:{enum:['pause','slow']},once:{type:'boolean'}}",
                                "id","query","path","op","value"),
                            Extended("oni_watches", "List active watches, including their last state. Requires X-ONI-Control.", "{}"),
                            Extended("oni_unwatch", "Remove a watch by id. Requires X-ONI-Control.", "{guard:{type:'object'},id:{type:'string'}}", "id"),
                            Extended("oni_events", "Replay up to 32 events after a cursor. Check session, next and gap. Requires X-ONI-Control.", "{after:{type:'integer',minimum:0}}"),
                            Extended("oni_messages", "Read the last 100 messages per channel in the current colony, current mode and developer participation policy. Includes platformVersion and chatRevision for polling.", "{}"),
                            Extended("oni_platform", "Host only. Apply mode, refresh online leases and silently backfill messages for the exact session and save. Legacy takeover values resolve to standby; training remains available. developerParticipation defaults to false for training message synchronization.", "{session:{type:'string'},saveId:{type:'string'},mode:{enum:['standby','assist','training','takeover']},ai:{type:'boolean'},developer:{type:'boolean'},developerParticipation:{type:'boolean'},busy:{type:'boolean'},ack:{type:'string'},migrated:{type:'boolean'},messages:{type:'array',maxItems:20,items:{type:'object'}}}", "session","saveId","mode","ai","developer"),
                            Extended("oni_send_message", "Deliver a session-bound chat, assignment, report or player feedback. Dispatch feedback remains available in every mode.", "{channel:{type:'string',enum:['player-ai','player-dev','ai-dev','group','dispatch']},sender:{type:'string',enum:['player','assistant','developer']},kind:{type:'string',enum:['chat','assignment','report','feedback']},taskId:{type:'string'},session:{type:'string'},id:{type:'string'},guard:{type:'object'},text:{type:'string',minLength:1,maxLength:1000}}", "text"),
                            Extended("oni_training", "Host feedback only: toggle training feedback with enabled, or deliver text with the current session. Requires X-ONI-Control.", "{enabled:{type:'boolean'},text:{type:'string',minLength:1,maxLength:1000},session:{type:'string'}}"),
                            Extended("oni_task_status", "Host only. Refresh transient agent task status, no chat or history.", "{id:{type:'string'},phase:{enum:['start','update','end']},text:{type:'string',maxLength:48}}", "id","phase"),
                            Extended("oni_rollback","Privileged host only. Explicit player request, exact save, prior replay analysis and physical in-game confirmation required. No approval command.",
                                "{op:{enum:['list','prepare','status','cancel','commit']},guard:{type:'object'},request:{type:'string'},id:{type:'string'},target:{type:'string'},analysis:{type:'string'}}","op"),
                            Extended("oni_assist","Host only. Inspect incidents, maintain a session-bound listener, send a suggestion or release it. No mode or permission changes.",
                                "{op:{enum:['state','pulse','notice','offer','clear','stop']},host:{type:'string'},session:{type:'string'},saveId:{type:'string'},id:{type:'string'},revision:{type:'integer'},text:{type:'string'},actions:{type:'array',minItems:1,maxItems:8,items:{type:'object'}},incidents:{type:'array',items:{type:'string'}}}"),
                            Extended("oni_ui", "Inspect the local UI or show a tab. Local sandbox test clicks require the current session.", "{open:{type:'boolean'},tab:{enum:['chat','operations','watches','events','history','blueprint']},click:{type:'string'},session:{type:'string'}}"),
                            Extended("oni_alert", "Show one in-game acknowledgment dialog for an important reminder.", "{guard:{type:'object'},text:{type:'string',minLength:1,maxLength:240}}", "text"),
                            Extended("oni_test_confirm", "Local test only: acknowledge the assistant's own dialog.", "{}"),
                            Extended("oni_stock_monitor", "Local player dashboard only. Configure per-world stock, food or spare battery alerts, or the global plan-when-short option. Requires current session and revision.", "{session:{type:'string'},revision:{type:'integer',minimum:0},op:{enum:['set','remove','enabled','planning']},id:{type:'string'},world:{type:'integer',minimum:0},metric:{enum:['amount','total','foodKcal','batteryJ']},item:{type:'string'},comparison:{enum:['lt','gt']},threshold:{type:'number',minimum:0},enabled:{type:'boolean'}}", "session","revision","op"),
                            Extended("oni_test_reply", "Local testing only. Fill the player's input and click Send. Never expose to agents.", "{text:{type:'string',minLength:1,maxLength:1000}}", "text"),
                            Extended("oni_screenshot", "Request a game screenshot and return its local PNG path.", "{}"),
                            Extended("oni_blueprint", "Read the player's explicitly shared regional blueprint in this world. Requires X-ONI-Control.", "{}"),
                            Extended("oni_test_blueprint", "Local UI test only. Requires a paused sandbox session.", "{session:{type:'string'},op:{type:'string'},key:{type:'string'},text:{type:'string'},x:{type:'integer'},y:{type:'integer'},x2:{type:'integer'},y2:{type:'integer'}}","session","op")
                        }
                    });
                    break;
                case "tools/call":
                    string name = parameters["name"]?.Type == JTokenType.String ? (string)parameters["name"] : null;
                    if (EXTENSIONS.Contains(name))
                    {
                        if (NeedsToken(name) && !authorized) return Error(id, -32001, "Local control token required");
                        var input = (parameters["arguments"] ?? new JObject()) as JObject;
                        if (input == null) return Error(id, -32602, "Expected arguments object");
                        JObject data;
                        try
                        {
                            if (name != "oni_events" && (load.Phase != "playing" || status == null || status.IsExpired()))
                                throw new InvalidOperationException("Need loaded colony: " + load.Phase);
                            if (authorized && !name.StartsWith("oni_test_") && name != "oni_ui" && name != "oni_screenshot") bridge.Contact();
                            data = bridge.Call(name, input);
                        }
                        catch (Exception e) { data = new JObject { ["error"] = e.Message }; }
                        result = new JObject {
                            ["isError"] = data["error"] != null || (bool?)data["ok"] == false,
                            ["structuredContent"] = data,
                            ["content"] = new JArray(new JObject { ["type"] = "text", ["text"] = data.ToString(Formatting.None) })
                        };
                        break;
                    }
                    if (name == DRAFT)
                    {
                        if (!authorized) return Error(id, -32001, "Local control token required");
                        if (!((parameters["arguments"] ?? new JObject()) is JObject input))
                            return Error(id, -32602, "Expected object");
                        JObject data;
                        try { data = load.draft.Request(input); }
                        catch (ArgumentException e) { return Error(id, -32602, e.Message); }
                        catch (InvalidOperationException e) { data = new JObject { ["error"] = e.Message }; }
                        result = JObject.FromObject(new { isError = data["error"] != null, structuredContent = data,
                            content = new[] { new { type = "text", text = data.ToString(Formatting.None) } } });
                        break;
                    }
                    if (name == NEW || name == NAMED)
                    {
                        if (!authorized) return Error(id, -32001, "Local control token required");
                        var options = parameters["arguments"] as JObject;
                        string field = name == NEW ? "difficulty" : "name";
                        if (options == null || options[field]?.Type != JTokenType.String ||
                            (name == NAMED ? options.Count != 1 :
                                options.Properties().Any(p => p.Name != field && p.Name != "world" && p.Name != "draft") ||
                                options["world"] != null && !JToken.DeepEquals(options["world"], new JValue("terra")) &&
                                    !(JToken.DeepEquals(options["world"], new JValue("cgm")) && JToken.DeepEquals(options["draft"],new JValue(true))) ||
                                options["draft"] != null && options["draft"].Type != JTokenType.Boolean))
                            return Error(id, -32602, "Expected valid " + field + " and options");
                        string value = (string)options[field];
                        if (name == NEW ? value != "survival" && value != "no_sweat" :
                            string.IsNullOrWhiteSpace(value) || value.Length > 100 ||
                            value.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || value.Contains(".."))
                            return Error(id, -32602, "Invalid " + field);
                        if (name == NEW)
                        {
                            if (options["world"] != null) value += ":" + (string)options["world"];
                            if ((bool?)options["draft"] == true) value += ":draft";
                        }
                        bool queued = load.Request(name + ":" + value);
                        result = JObject.FromObject(new { isError = !queued, content = new[] {
                            new { type="text", text=queued ? name + " queued" : "Requires idle main menu" } } });
                        break;
                    }
                    if (name != TOOL && name != LOAD && name != QUIT && name != PAUSE)
                        return Error(id, -32602, "Unknown tool");
                    if (name == QUIT && !authorized) return Error(id, -32001, "Local control token required");
                    var args = parameters["arguments"];
                    if (args != null && (!(args is JObject) || args.HasValues))
                        return Error(id, -32602, "Expected empty arguments");
                    if (name != TOOL)
                    {
                        bool accepted = load.Request(name);
                        result = JObject.FromObject(new {
                            isError = !accepted,
                            content = new[] { new { type = "text", text = accepted ? name + " queued" : "Not available: " + load.Phase } }
                        });
                    }
                    else
                    {
                        if (authorized) bridge.Contact();
                        result = ToolResult(status, load.Phase, load.focused, load.BootId, bridge.identity.NewColony,
                            authorized ? bridge.identity.Session : null, authorized ? bridge.identity.SaveId : null);
                    }
                    break;
                default:
                    return Error(id, -32601, "Method not found");
            }
            return new JObject { ["jsonrpc"] = RPC, ["id"] = id, ["result"] = result };
        }

        /// <summary>同时返回文本与结构化快照，无存档时报告工具错误。</summary>
        private static JObject ToolResult(Status status, string phase, bool focused, string bootId, bool newColony,
            string session, string saveId)
        {
            if (status == null || status.IsExpired())
            {
                var stale = new JObject { ["phase"] = phase, ["focused"] = focused,
                    ["bootId"] = bootId, ["modVersion"] = MOD_VERSION };
                if (session != null) stale["session"] = session;
                if (saveId != null) stale["saveId"] = saveId;
                if (phase == "playing") stale["newColony"] = newColony;
                return JObject.FromObject(new
                {
                    isError = true,
                    structuredContent = stale,
                    content = new[] { new { type = "text", text = stale.ToString(Formatting.None) } }
                });
            }
            var data = JObject.FromObject(status);
            data["phase"] = phase;
            data["focused"] = focused;
            data["bootId"] = bootId;
            data["modVersion"] = MOD_VERSION;
            if (session != null) data["session"] = session;
            if (saveId != null) data["saveId"] = saveId;
            if (phase == "playing") data["newColony"] = newColony;
            return new JObject
            {
                ["structuredContent"] = data,
                ["content"] = new JArray(new JObject { ["type"] = "text", ["text"] = data.ToString(Formatting.None) })
            };
        }
    }
}
