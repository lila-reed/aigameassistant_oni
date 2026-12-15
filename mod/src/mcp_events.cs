using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>按进程编号的有界日志。读者有各自的游标，读取不会消费事件。</summary>
    internal sealed class McpEvents
    {
        /// <summary>保留的事件上限。</summary>
        private const int CAPACITY = 256;
        /// <summary>进程重启后客户端可据此识别游标失效。</summary>
        private readonly string session = Guid.NewGuid().ToString("N");
        /// <summary>发布后不再修改的事件。</summary>
        private readonly Queue<JObject> history = new Queue<JObject>();
        /// <summary>最后一次发布序号。</summary>
        private long sequence;
        /// <summary>隔离长连接，给普通 MCP 请求保留槽位。</summary>
        private readonly SemaphoreSlim streams = new SemaphoreSlim(3);

        /// <summary>仍有活跃的 SSE 监听者。</summary>
        internal bool Connected => streams.CurrentCount < 3;

        /// <summary>只入内存，不在游戏线程执行网络写入。</summary>
        public void Publish(string kind, JObject data)
        {
            lock (history)
            {
                if (history.Count == CAPACITY) history.Dequeue();
                history.Enqueue(new JObject {
                    ["id"] = ++sequence, ["session"] = session, ["kind"] = kind,
                    ["utc"] = System.DateTime.UtcNow.ToString("O"), ["data"] = data
                });
                Monitor.PulseAll(history);
            }
        }

        /// <summary>分页补读，游标落后于历史窗口时明确报告缺口。</summary>
        public JObject Read(long after, bool wait = false)
        {
            JObject[] entries;
            long first, last;
            lock (history)
            {
                if (wait && sequence == after) Monitor.Wait(history, 5000);
                last = sequence;
                first = last - history.Count + 1;
                entries = history.Where(e => (long)e["id"] > after).Take(32).ToArray();
            }
            return JObject.FromObject(new {
                session, first, last, gap = after < first - 1 || after > last,
                next = entries.Length == 0 ? last : (long)entries.Last()["id"], events = entries
            });
        }

        /// <summary>独立 SSE 通道，支持 Last-Event-ID 和心跳。慢读者不会占用主线程。</summary>
        public void Stream(HttpListenerContext context, HttpListener listener)
        {
            var response = context.Response;
            var request = context.Request;
            string cursor = request.Headers["Last-Event-ID"] ?? request.QueryString["after"] ?? "0";
            if (!long.TryParse(cursor, out long after) || after < 0) { response.StatusCode = 400; return; }
            if (!streams.Wait(0)) { response.StatusCode = 503; return; }
            try
            {
                response.ContentType = "text/event-stream; charset=utf-8";
                response.Headers["Cache-Control"] = "no-cache";
                response.SendChunked = true;
                Write(response, ": connected\n\n");
                while (listener.IsListening)
                {
                    var batch = Read(after, true);
                    if ((bool)batch["gap"])
                        Write(response, "event: gap\ndata: " + batch.ToString(Formatting.None) + "\n\n");
                    foreach (var evt in batch["events"])
                        Write(response, "id: " + evt["id"] + "\ndata: " + evt.ToString(Formatting.None) + "\n\n");
                    after = (long)batch["next"];
                    if (!batch["events"].HasValues) Write(response, ": heartbeat\n\n");
                }
            }
            finally { streams.Release(); }
        }

        /// <summary>每条消息独立刷新。</summary>
        private static void Write(HttpListenerResponse response, string text)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(text);
            response.OutputStream.Write(bytes, 0, bytes.Length);
            response.OutputStream.Flush();
        }
    }
}
