using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>一个存档的纯文本会话。只在游戏主线程访问。</summary>
    internal sealed class McpChat
    {
        /// <summary>存档头中的可选私有字段。</summary>
        private const string FIELD = "lilaOniMcpMessagesV1";
        /// <summary>消息数量硬上限。</summary>
        internal const int LIMIT = 100;
        /// <summary>与网页和输入框共用的 UTF-16 长度限制。</summary>
        internal const int MAX_TEXT = 1000;
        /// <summary>按发送时间从早到晚排列。</summary>
        private readonly JArray entries = new JArray();
        private readonly Dictionary<string, JObject> clientMessages = new Dictionary<string, JObject>();
        private bool preserveLegacyField;
        private JToken legacyField;
        /// <summary>供窗口检测列表变化。</summary>
        internal int Revision { get; private set; }
        /// <summary>供游戏 UI 只读遍历。</summary>
        internal JArray Entries => entries;

        /// <summary>验证输入，禁止空消息和异常长度。</summary>
        internal static string Validate(JToken text)
        {
            if (text?.Type != JTokenType.String || string.IsNullOrWhiteSpace((string)text) || ((string)text).Length > MAX_TEXT)
                throw new ArgumentException("Expected nonblank text up to 1000 characters");
            return ((string)text).Trim();
        }

        /// <summary>同一编号可关联存档、网页与事件流。</summary>
        internal JObject Add(string source, string text, string channel = null, string sender = null, string taskId = null, string kind = null, string messageId = null, DateTimeOffset? utc = null)
        {
            if (messageId != null && clientMessages.TryGetValue(messageId, out var prior))
            {
                if ((string)prior["text"] != Validate(text) || (string)prior["channel"] != channel ||
                    (string)prior["sender"] != sender || (string)prior["taskId"] != taskId || (string)prior["kind"] != kind)
                    throw new InvalidOperationException("Message id conflicts with a previous message");
                return (JObject)prior.DeepClone();
            }
            channel = channel ?? "player-ai";
            sender = sender ?? (source == "game" ? "player" : "assistant");
            var entry = new JObject {
                ["id"] = messageId ?? Guid.NewGuid().ToString("N"), ["source"] = source,
                ["utc"] = (utc ?? System.DateTimeOffset.UtcNow).ToString("O"), ["text"] = Validate(text)
            };
            if (channel != null) entry["channel"] = channel;
            if (sender != null) entry["sender"] = sender;
            if (taskId != null) entry["taskId"] = taskId;
            if (kind != null) entry["kind"] = kind;
            entries.Add(entry);
            clientMessages[(string)entry["id"]] = entry;
            foreach (string staleId in entries.OfType<JObject>().Where(row => (string)row["channel"] == channel)
                .OrderBy(row => DateTimeOffset.Parse((string)row["utc"]).UtcDateTime).Take(Math.Max(0, entries.Count(row => (string)row["channel"] == channel) - LIMIT))
                .Select(row => (string)row["id"]).ToArray())
            {
                entries.Remove(entries.OfType<JObject>().First(row => (string)row["id"] == staleId));
                clientMessages.Remove(staleId);
            }
            SortEntries();
            Revision++;
            return entry;
        }

        /// <summary>返回独立副本，网络线程不访问活动存档。</summary>
        internal JObject Read() => new JObject { ["messages"] = entries.DeepClone() };

        /// <summary>卸载或新开存档时清空。</summary>
        internal void Clear()
        {
            entries.Clear();
            clientMessages.Clear();
            preserveLegacyField = false;
            legacyField = null;
            Revision++;
        }

        /// <summary>保留日期字符串原文并限制解析深度。</summary>
        internal static JObject Parse(byte[] bytes)
        {
            using (var reader = new JsonTextReader(new StringReader(Encoding.UTF8.GetString(bytes)))
                { DateParseHandling = DateParseHandling.None, MaxDepth = 32 })
                return JObject.Load(reader);
        }

        /// <summary>聊天仅驻留内存。平台确认迁移前原样保留旧档字段，确认后从下次存档头剔除。</summary>
        internal byte[] Attach(byte[] header)
        {
            var data = Parse(header);
            if (preserveLegacyField && legacyField != null) data[FIELD] = legacyField.DeepClone();
            else
            {
                if (data.Property(FIELD) == null) return header;
                data.Remove(FIELD);
            }
            return Encoding.UTF8.GetBytes(data.ToString(Formatting.None));
        }

        /// <summary>平台确认已读取旧档消息后允许保存时移除迁移字段。</summary>
        internal void MarkMigrated() { preserveLegacyField = false; legacyField = null; }

        /// <summary>只接受结构正确的记录。旧档无字段时保持空列表。</summary>
        internal void Restore(byte[] header)
        {
            Clear();
            var root = Parse(header);
            if (!(root[FIELD] is JArray list)) return;
            preserveLegacyField = true;
            legacyField = list.DeepClone();
            foreach (var row in list.Skip(Math.Max(0, list.Count - LIMIT)).OfType<JObject>())
            {
                if (row["id"]?.Type != JTokenType.String || !Guid.TryParse((string)row["id"], out _)
                    || row["utc"]?.Type != JTokenType.String || !DateTimeOffset.TryParse((string)row["utc"], out _)
                    || row["source"]?.Type != JTokenType.String || ((string)row["source"] != "game" && (string)row["source"] != "external" && (string)row["source"] != "host")
                    || row["text"]?.Type != JTokenType.String || string.IsNullOrWhiteSpace((string)row["text"])
                    || ((string)row["text"]).Length > MAX_TEXT) continue;
                var restored = new JObject { ["id"] = row["id"], ["source"] = row["source"], ["utc"] = row["utc"], ["text"] = row["text"] };
                string channel = (string)row["channel"];
                string sender = (string)row["sender"];
                restored["channel"] = new[] { "player-ai", "player-dev", "ai-dev", "group", "dispatch" }.Contains(channel) ? channel : "player-ai";
                restored["sender"] = new[] { "player", "assistant", "developer" }.Contains(sender) ? sender :
                    ((string)row["source"] == "game") ? "player" : "assistant";
                foreach (string key in new[] { "taskId", "kind" })
                    if (row[key]?.Type == JTokenType.String) restored[key] = row[key];
                entries.Add(restored);
                if (Guid.TryParseExact((string)restored["id"], "N", out _)) clientMessages[(string)restored["id"]] = (JObject)restored.DeepClone();
            }
            SortEntries();
        }

        private void SortEntries()
        {
            var sorted = entries.OfType<JObject>().OrderBy(row => DateTimeOffset.Parse((string)row["utc"]).UtcDateTime).ToArray();
            entries.Clear();
            foreach (var row in sorted) entries.Add(row);
        }
    }
}
