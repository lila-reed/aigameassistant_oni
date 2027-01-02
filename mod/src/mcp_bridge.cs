using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>仅由主线程调用的游戏适配器。</summary>
    internal interface IMcpGame
    {
        /// <summary>列出当前可用的分组及操作。</summary>
        JObject Catalog();
        /// <summary>读取一个有界的数据分组。</summary>
        JObject Read(JObject query);
        /// <summary>执行一项已知操作。</summary>
        JObject Execute(string action, JObject args);
        void ShowPauseReason(string reason);
    }

    /// <summary>会话无关的主线程调度器，所有游戏调用只在 Pump 中执行。</summary>
    internal sealed class McpBridge
    {
        /// <summary>存档内的值守设置、事件和许可，只有游戏主线程访问。</summary>
        internal readonly McpAttention attention;
        /// <summary>与实时通知、聊天和任务回执独立的短期历史。</summary>
        internal readonly McpReplay replay = new McpReplay();
        internal McpBridge() { attention = new McpAttention(this); }

        /// <summary>等待主线程的工作项。</summary>
        private sealed class Job
        {
            /// <summary>命令名称。</summary>
            internal string tool;
            /// <summary>参数。</summary>
            internal JObject args;
            /// <summary>结果或错误。</summary>
            internal readonly TaskCompletionSource<JObject> reply = new TaskCompletionSource<JObject>();
            /// <summary>超时后尚未开始的工作不可再执行。</summary>
            internal bool started;
        }

        /// <summary>客户端断开不会取消已登记的规则。</summary>
        private readonly McpWatches watches = new McpWatches();
        /// <summary>进程内可补读的事件流。</summary>
        internal readonly McpEvents events = new McpEvents();
        /// <summary>工作队列，HTTP 端并发数另有限制。</summary>
        private readonly ConcurrentQueue<Job> jobs = new ConcurrentQueue<Job>();
        /// <summary>保留最近的操作回执以支持重试。</summary>
        private readonly Queue<JObject> receipts = new Queue<JObject>();

        /// <summary>仅在主线程读写当前存档的消息。</summary>
        internal readonly McpChat chat = new McpChat();
        /// <summary>存档身份、读档会话和训练反馈开关。</summary>
        internal readonly SaveIdentity identity = new SaveIdentity();
        /// <summary>只属于当前存档会话的操作记录。</summary>
        internal readonly McpActivity activity = new McpActivity();
        /// <summary>UI 操作由 Unity 在加载时绑定。</summary>
        internal Func<string, JObject, JObject> ui { get; set; }
        /// <summary>最后一次携带令牌的正常工具通信时间。</summary>
        private long lastContact;
        /// <summary>无状态 HTTP 使用最近 15 秒的活动作为在线标记。</summary>
        internal bool Recent => System.DateTime.UtcNow.Ticks - System.Threading.Interlocked.Read(ref lastContact) < 15 * TimeSpan.TicksPerSecond;
        /// <summary>从网络线程报告最近活动。</summary>
        internal void Contact() => System.Threading.Interlocked.Exchange(ref lastContact, System.DateTime.UtcNow.Ticks);
        /// <summary>仅在窗口展示时获取当前规则。</summary>
        internal JArray Rules => (JArray)watches.Describe()["watches"];

        /// <summary>双向消息共享历史及事件通道。</summary>
        internal void Send(string source, string message, string channel = "player-ai", string sender = null, string taskId = null, string kind = "chat", string id = null)
        {
            var revision = chat.Revision;
            var entry = chat.Add(source, message, channel, sender ?? (source == "game" ? "player" : "assistant"), taskId, kind, id);
            if (revision == chat.Revision) return;
            events.Publish("message", entry);
        }

        /// <summary>等待真实执行结果。已开始执行的超时操作可用相同编号重试。</summary>
        internal JObject Call(string tool, JObject args)
        {
            if (tool == "oni_events")
            {
                Only(args, "after");
                return events.Read(Int(args, "after", 0, int.MaxValue, 0));
            }
            if (jobs.Count >= 16) throw new InvalidOperationException("Game queue busy");
            var job = new Job { tool = tool, args = args };
            jobs.Enqueue(job);
            if (job.reply.Task.Wait(3500)) return job.reply.Task.Result;
            lock (job)
            {
                if (!job.started) job.reply.TrySetCanceled();
                throw new InvalidOperationException(job.started ? "Still executing. Retry with the same requestId." : "Main thread timeout; cancelled");
            }
        }

        /// <summary>每帧至多处理一批请求。每次采样评估一次监测条件。</summary>
        internal void Pump(IMcpGame game, bool sample)
        {
            if (jobs.TryDequeue(out var job))
            {
                lock (job)
                {
                    if (!job.reply.Task.IsCanceled) job.started = true;
                }
                if (job.started)
                {
                    try { job.reply.TrySetResult(Dispatch(game, job.tool, job.args)); }
                    catch (Exception e) { job.reply.TrySetResult(new JObject { ["error"] = e.Message }); }
                }
            }
            if (sample) watches.Sample(game, events, activity);
        }

        /// <summary>切换存档时取消排队工作与旧规则，保留可补读事件。</summary>
        internal void Clear()
        {
            while (jobs.TryDequeue(out var job)) job.reply.TrySetResult(new JObject { ["error"] = "Colony unloaded" });
            watches.Clear();
            chat.Clear();
            replay.Close();
            identity.ClearSave();
            attention.Clear();
            activity.Clear();
            receipts.Clear();
            events.Publish("unloaded", new JObject());
        }

        /// <summary>按工具名称分派。</summary>
        private JObject Dispatch(IMcpGame game, string tool, JObject args)
        {
            if (args["guard"] != null && (tool=="oni_execute" || tool=="oni_record" || tool=="oni_watch" || tool=="oni_unwatch" || tool=="oni_send_message" || tool=="oni_alert"))
            {
                attention.Guard(args["guard"] as JObject ?? throw new ArgumentException("Expected guard object"),
                    tool=="oni_execute" ? args["actions"] as JArray : null);
                if (args["guard"]["world"]!=null && (int)args["guard"]["world"]!=(int)game.Read(new JObject {["group"]="status"})["activeWorld"])
                    throw new InvalidOperationException("Active world changed");
                args.Remove("guard");
            }
            switch (tool)
            {
                case "oni_rollback":
                    if (ui == null) throw new InvalidOperationException("Game UI unavailable");
                    return ui(tool,args);
                case "oni_history": return replay.Query(args);
                case "oni_record":
                    var receipt = replay.Record(args);
                    if ((bool?)receipt["created"] == true || (bool?)receipt["removed"] == true)
                        activity.Record((string)args["op"] == "add" ? "开始局部复盘" : "停止局部复盘", (string)args["id"]);
                    return receipt;
                case "oni_assist": return attention.Command(args,game);
                case "oni_platform": return attention.ApplyPlatform(args);
                case "oni_task_status":
                    return activity.Progress(args);
                case "oni_messages": Only(args); return ReadMessages();
                case "oni_training":
                    if (args["enabled"] != null)
                    {
                        Only(args, "enabled");
                        if (args["enabled"].Type != JTokenType.Boolean) throw new ArgumentException("enabled must be boolean");
                        return new JObject { ["enabled"] = identity.SetTrainingFeedback((bool)args["enabled"]), ["delivered"] = false };
                    }
                    Only(args, "text", "session");
                    if (args["text"] == null || args["session"] == null) throw new ArgumentException("Expected enabled or text and session");
                    bool delivered = identity.TrainingFeedback && (string)args["session"] == identity.Session;
                    if (delivered) Send("host", "图书馆管理员：" + McpChat.Validate(args["text"]));
                    return new JObject { ["enabled"] = identity.TrainingFeedback, ["delivered"] = delivered };
                case "oni_send_message":
                    Only(args, "text", "channel", "sender", "taskId", "kind", "session", "id");
                    string text = McpChat.Validate(args["text"]);
                    string channel = args["channel"] == null ? "player-ai" : Text(args, "channel");
                    string sender = args["sender"] == null ? "assistant" : Text(args, "sender");
                    string kind = args["kind"] == null ? "chat" : Text(args, "kind");
                    string taskId = args["taskId"] == null ? null : Text(args, "taskId");
                    string id = args["id"] == null ? null : Text(args, "id");
                    string session = args["session"] == null ? identity.Session : Text(args, "session");
                    if (session != identity.Session) throw new InvalidOperationException("Colony session changed");
                    if (!new[] { "player-ai", "player-dev", "ai-dev", "group", "dispatch" }.Contains(channel) ||
                        !new[] { "player", "assistant", "developer" }.Contains(sender) || !new[] { "chat", "assignment", "report", "feedback" }.Contains(kind))
                        throw new ArgumentException("Invalid channel message");
                    if (id != null && !System.Text.RegularExpressions.Regex.IsMatch(id, "^[0-9a-f]{32}$")) throw new ArgumentException("id must be 32 lowercase hex characters");
                    if (taskId != null && !Guid.TryParseExact(taskId, "D", out _)) throw new ArgumentException("taskId must be UUID");
                    if ((sender == "player" && channel != "player-ai" && channel != "player-dev" && channel != "group" && channel != "dispatch") ||
                        (sender == "assistant" && channel != "player-ai" && channel != "ai-dev" && channel != "group" && channel != "dispatch") ||
                        (sender == "developer" && channel != "player-dev" && channel != "ai-dev" && channel != "group" && channel != "dispatch"))
                        throw new ArgumentException("Sender is not a member of channel");
                    if (attention.Mode == "training" && !attention.DeveloperParticipation &&
                        (sender == "developer" || (channel != "player-ai" && channel != "dispatch")))
                        throw new InvalidOperationException("Developer channels are disabled for this training session");
                    if (channel == "dispatch" && (taskId == null ||
                        !(sender == "player" && (kind == "assignment" || kind == "feedback") || (sender == "assistant" || sender == "developer") && kind == "report")))
                        throw new ArgumentException("Dispatch requires a task id and an allowed assignment, feedback or report role");
                    if (channel != "dispatch" && (kind == "assignment" || kind == "report" || kind == "feedback")) throw new ArgumentException("Assignment, feedback and report must use dispatch channel");
                    if (channel == "dispatch" && kind != "feedback")
                    {
                        if (attention.Mode != "assist" && attention.Mode != "training") throw new InvalidOperationException("Dispatch requires assist or training mode");
                        if (attention.Mode == "training" && !attention.TrainingReady) throw new InvalidOperationException("Training is offline; dispatch is blocked");
                    }
                    Send(sender == "player" ? "game" : "external", text, channel, sender, taskId, kind, id);
                    activity.Record("发送消息");
                    return ReadMessages();
                case "oni_alert":
                    if (ui == null) throw new InvalidOperationException("Game UI unavailable");
                    var shown = ui(tool, args);
                    activity.Record("弹窗提醒", (string)args["text"]);
                    return shown;
                case "oni_test_confirm":
                case "oni_stock_monitor":
                case "oni_blueprint":
                case "oni_test_blueprint":
                case "oni_screenshot":
                case "oni_ui":
                case "oni_test_reply":
                    if (ui == null) throw new InvalidOperationException("Game UI unavailable");
                    return ui(tool, args);
                case "oni_catalog": Only(args); return game.Catalog();
                case "oni_query":
                    Only(args, "queries");
                    var rows = new JArray();
                    foreach (JObject query in List(args, "queries", 16))
                    {
                        try { rows.Add(new JObject { ["group"] = Text(query, "group"), ["data"] = game.Read(query) }); }
                        catch (Exception e) { rows.Add(new JObject { ["error"] = e.Message }); }
                    }
                    return new JObject { ["results"] = rows, ["ok"] = rows.All(row => row["error"] == null) };
                case "oni_execute": return Execute(game, args);
                case "oni_watch":
                    int before = watches.Count;
                    var registration = watches.Register(game, args);
                    if (watches.Count > before) activity.Record("添加监测", (string)args["id"]);
                    return registration;
                case "oni_unwatch":
                    var removal = watches.Remove(args);
                    if ((bool)removal["removed"]) activity.Record("取消监测", (string)args["id"]);
                    return removal;
                case "oni_watches": Only(args); return watches.Describe();
                default: throw new ArgumentException("Unknown command");
            }
        }

        /// <summary>稳定会话信封，消息工具共享相同字段。</summary>
        private JObject ReadMessages()
        {
            var result = chat.Read();
            if (attention.Mode == "training" && !attention.DeveloperParticipation)
                result["messages"] = new JArray(result["messages"].Where(row =>
                    (string)row["channel"] == "player-ai" || (string)row["channel"] == "dispatch"));
            result["session"] = identity.Session;
            result["saveId"] = identity.SaveId;
            result["mode"] = attention.Mode;
            result["developerParticipation"] = attention.DeveloperParticipation;
            result["platformVersion"] = 1;
            result["chatRevision"] = chat.Revision;
            return result;
        }

        /// <summary>顺序执行，首次失败后停止，不回滚已完成操作。</summary>
        private JObject Execute(IMcpGame game, JObject args)
        {
            Only(args, "requestId", "actions");
            string id = Text(args, "requestId");
            var actions = List(args, "actions", 16);
            var previous = receipts.FirstOrDefault(r => (string)r["requestId"] == id);
            if (previous != null)
            {
                if (!JToken.DeepEquals(previous["actions"], actions)) throw new ArgumentException("requestId already used with different actions");
                return (JObject)previous.DeepClone();
            }
            var rows = new JArray();
            bool ok = true;
            foreach (JObject item in actions)
            {
                try
                {
                    Only(item, "action", "args");
                    string action = Text(item, "action");
                    var parameters = (item["args"] ?? new JObject()) as JObject;
                    if (parameters == null) throw new ArgumentException("Expected object args");
                    if (action=="pause") attention.Released();
                    rows.Add(new JObject { ["action"] = action, ["result"] = game.Execute(action, parameters) });
                    activity.Executed(action, parameters);
                }
                catch (Exception e)
                {
                    ok = false;
                    activity.Executed(item["action"]?.ToString(), item["args"] as JObject, e.Message);
                    rows.Add(new JObject { ["error"] = e.Message });
                    break;
                }
            }
            var receipt = new JObject { ["requestId"] = id, ["actions"] = actions, ["ok"] = ok, ["results"] = rows };
            if (receipts.Count >= 128) receipts.Dequeue();
            receipts.Enqueue(receipt);
            events.Publish("execution", receipt);
            return (JObject)receipt.DeepClone();
        }
    }
}
