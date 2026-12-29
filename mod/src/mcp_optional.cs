using System;
using System.Collections.Concurrent;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>开局专用工作队列。网络线程只访问 JSON，所有游戏调用留在主线程。</summary>
    internal sealed class McpOptional
    {
        internal static string State(bool installed, bool enabled, bool active, bool loaded)
        {
            if (!installed) return "missing";
            if (!enabled) return "disabled";
            if (!active || !loaded) return "unavailable";
            return "ready";
        }

        private sealed class Job
        {
            internal JObject input;
            internal readonly TaskCompletionSource<JObject> reply = new TaskCompletionSource<JObject>();
            internal bool started;
        }
        private readonly ConcurrentQueue<Job> queue = new ConcurrentQueue<Job>();
        internal volatile JObject summary;

        internal JObject Request(JObject input)
        {
            McpInput.Only(input, "op", "args");
            if (!(input["args"] is JObject) || queue.Count >= 4 || summary == null)
                throw new InvalidOperationException("Opening adapter unavailable or busy");
            var job = new Job { input = input };
            queue.Enqueue(job);
            if (job.reply.Task.Wait(3500)) return job.reply.Task.Result;
            lock (job)
            {
                if (!job.started) job.reply.TrySetCanceled();
                throw new InvalidOperationException(job.started ? "Read back before retrying" : "Opening operation cancelled");
            }
        }

        internal void Pump(Func<string, JObject, object> handler)
        {
            if (!queue.TryDequeue(out var job)) return;
            lock (job)
            {
                if (job.reply.Task.IsCanceled) return;
                job.started = true;
            }
            try
            {
                var result = handler((string)job.input["op"], (JObject)job.input["args"]);
                job.reply.TrySetResult(JObject.FromObject(result));
            }
            catch (Exception e)
            {
                job.reply.TrySetResult(new JObject { ["error"] = e.GetBaseException().Message });
            }
        }
    }
}
