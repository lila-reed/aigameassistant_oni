using System;
using System.Net;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;

namespace Lila.OniMcp
{
    /// <summary>仅监听 IPv4 回环地址，使用 Streamable HTTP 的单 JSON 响应模式。</summary>
    internal sealed class McpServer : IDisposable
    {
        /// <summary>本机 Agent 连接地址。</summary>
        public const string URL = "http://127.0.0.1:18741/mcp/";
        /// <summary>单次请求的最大字节数。</summary>
        private const int MAX_BYTES = 64 * 1024;
        /// <summary>读取请求及发送响应的时间限制。</summary>
        private const int TIMEOUT_MS = 8000;
        /// <summary>限制未完成请求数。</summary>
        private readonly SemaphoreSlim slots = new SemaphoreSlim(8);
        /// <summary>由系统 HTTP 实现处理请求分帧。</summary>
        private readonly HttpListener listener = new HttpListener();
        /// <summary>由游戏线程发布，不在后台访问游戏对象。</summary>
        public volatile Status latest;
        /// <summary>主线程查询、控制与订阅。</summary>
        public readonly McpBridge bridge = new McpBridge();
        /// <summary>生命周期命令。</summary>
        public readonly McpLoad load = new McpLoad();

        /// <summary>退出命令需持有本机当前用户的会话令牌。</summary>
        private readonly string controlToken;

        /// <summary>同步报告绑定失败，在后台等待连接。</summary>
        public McpServer(string url = URL, string token = null)
        {
            controlToken = token;
            listener.Prefixes.Add(url);
            try
            {
                listener.Start();
                Task.Run(Accept);
            }
            catch
            {
                listener.Close();
                throw;
            }
        }

        /// <summary>独立处理每个连接，关闭监听器时退出。</summary>
        private async Task Accept()
        {
            while (listener.IsListening)
            {
                try
                {
                    var context = await listener.GetContextAsync();
                    if (!slots.Wait(0))
                    {
                        context.Response.StatusCode = 503;
                        context.Response.Close();
                        continue;
                    }
                    _ = Task.Run(() => Serve(context));
                }
                catch (ObjectDisposedException) { return; }
                catch (HttpListenerException) { if (!listener.IsListening) return; }
            }
        }

        /// <summary>限制慢请求，隔离对端断线和格式异常。</summary>
        private void Serve(HttpListenerContext context)
        {
            var response = context.Response;
            try
            {
                bool stream = context.Request.HttpMethod == "GET" && context.Request.Url.AbsolutePath == "/mcp/events/";
                using (var timer = new System.Threading.Timer(_ => Abort(response), null, stream ? Timeout.Infinite : TIMEOUT_MS, Timeout.Infinite))
                {
                    response.KeepAlive = false;
                    int code = Process(context);
                    if (code != 200) response.StatusCode = code;
                    response.Close();
                }
            }
            catch (Exception) { Abort(response); }
            finally { slots.Release(); }
        }

        /// <summary>容忍定时器与响应正常结束之间的竞争。</summary>
        private static void Abort(HttpListenerResponse response)
        {
            try { response.Abort(); }
            catch (ObjectDisposedException) { }
            catch (HttpListenerException) { }
        }

        /// <summary>拒绝跨源和非本机请求，仅接受有界 JSON POST。</summary>
        private int Process(HttpListenerContext context)
        {
            var request = context.Request;
            var response = context.Response;
            if (!IPAddress.IsLoopback(request.RemoteEndPoint.Address) ||
                request.Headers["Host"] != request.LocalEndPoint.ToString() ||
                request.Headers["Origin"] != null) return 403;
            bool authorized = !string.IsNullOrEmpty(controlToken) && request.Headers["X-ONI-Control"] == controlToken;
            if (request.HttpMethod == "GET" && request.Url.AbsolutePath == "/mcp/events/")
            {
                if (!authorized) return 403;
                bridge.events.Stream(context, listener);
                return 200;
            }
            if (request.Url.AbsolutePath != "/mcp/") return 404;
            if (request.HttpMethod != "POST")
            {
                response.Headers["Allow"] = "POST";
                return 405;
            }
            string version = request.Headers["MCP-Protocol-Version"];
            if (version != null && !McpProtocol.Supports(version)) return 400;
            if (!string.Equals(request.ContentType?.Split(';')[0].Trim(), "application/json",
                StringComparison.OrdinalIgnoreCase)) return 415;
            if (request.ContentLength64 > MAX_BYTES) return 413;
            var buffer = new byte[request.ContentLength64 < 0 ? MAX_BYTES + 1 : (int)request.ContentLength64];
            int count = 0;
            while (count < buffer.Length)
            {
                int read = request.InputStream.Read(buffer, count, buffer.Length - count);
                if (read == 0) break;
                count += read;
            }
            if (count > MAX_BYTES) return 413;
            var reply = McpProtocol.Handle(Encoding.UTF8.GetString(buffer, 0, count), latest, load, authorized, bridge);
            if (reply == null) return 202;
            var bytes = Encoding.UTF8.GetBytes(reply.ToString(Formatting.None));
            response.ContentType = "application/json";
            response.ContentLength64 = bytes.Length;
            response.OutputStream.Write(bytes, 0, bytes.Length);
            return 200;
        }

        /// <summary>退出游戏时取消待处理连接。</summary>
        public void Dispose() => listener.Close();
    }
}
