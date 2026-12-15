using System;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>各工具共用的严格参数检查。</summary>
    internal static class McpInput
    {
        /// <summary>拒绝未知参数，避免拼写错误触发默认操作。</summary>
        internal static void Only(JObject obj, params string[] keys)
        {
            foreach (var field in obj.Properties())
                if (!keys.Contains(field.Name)) throw new ArgumentException("Unexpected field: " + field.Name);
        }

        /// <summary>检查必填字符串。</summary>
        internal static string Text(JObject obj, string key)
        {
            if (obj[key]?.Type != JTokenType.String || string.IsNullOrWhiteSpace((string)obj[key]) || ((string)obj[key]).Length > 128)
                throw new ArgumentException("Expected nonempty string (max 128): " + key);
            return (string)obj[key];
        }

        /// <summary>限定整数范围。</summary>
        internal static int Int(JObject obj, string key, int min, int max, int? fallback = null)
        {
            if (obj[key] == null && fallback.HasValue) return fallback.Value;
            if (obj[key]?.Type != JTokenType.Integer || !int.TryParse(obj[key].ToString(), out int n) || n < min || n > max)
                throw new ArgumentException(key + " outside " + min + ".." + max);
            return n;
        }

        /// <summary>校验非空批量请求的结构。</summary>
        internal static JArray List(JObject obj, string key, int max)
        {
            var list = obj[key] as JArray;
            if (list == null || list.Count < 1 || list.Count > max || list.Any(t => !(t is JObject)))
                throw new ArgumentException(key + " expects 1.." + max + " objects");
            return list;
        }
    }
}
