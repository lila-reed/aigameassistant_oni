using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>新复制人默认优先级与饮食、门默认权限的严格输入契约。</summary>
    internal static class DuplicantDefaultContract
    {
        /// <summary>设置 Immigration 存档内指定工作组的默认个人优先级并回读。</summary>
        internal static JObject SetPriority(JObject args, ISet<string> groups, Func<string, int> read, Action<string, int> write)
        {
            McpInput.Only(args, "choreGroup", "priority");
            string group = McpInput.Text(args, "choreGroup");
            if (!groups.Contains(group)) throw new ArgumentException("Unknown or non-customizable work group: " + group);
            int priority = McpInput.Int(args, "priority", 0, 5);
            int previous = read(group);
            if (previous != priority) write(group, priority);
            int actual = read(group);
            if (actual != priority) throw new InvalidOperationException("Default work priority did not match its readback");
            return new JObject
            {
                ["choreGroup"] = group,
                ["previous"] = previous,
                ["priority"] = actual,
                ["changed"] = previous != actual
            };
        }

        /// <summary>修改按档保存的新复制人默认禁食列表，并回读 permitted 语义。</summary>
        internal static JObject SetDiet(JObject args, ISet<string> tags, Func<string, bool> isForbidden, Action<string, bool> setForbidden)
        {
            McpInput.Only(args, "tag", "permitted");
            string tag = McpInput.Text(args, "tag");
            if (!tags.Contains(tag)) throw new ArgumentException("Tag is not a discovered edible or medicine: " + tag);
            if (args["permitted"]?.Type != JTokenType.Boolean) throw new ArgumentException("Expected permitted boolean");
            bool permitted = (bool)args["permitted"];
            bool previous = !isForbidden(tag);
            if (previous != permitted) setForbidden(tag, !permitted);
            bool actual = !isForbidden(tag);
            if (actual != permitted) throw new InvalidOperationException("Default diet permission did not match its readback");
            return new JObject
            {
                ["tag"] = tag,
                ["previousPermitted"] = previous,
                ["permitted"] = actual,
                ["changed"] = previous != actual
            };
        }

        /// <summary>验证门默认权限枚举，门坐标由 DoorSettings 在解析目标前严格检查。</summary>
        internal static JObject SetDoorPermission(JObject args, ISet<string> tags, Func<string, string> read, Action<string, string> write)
        {
            McpInput.Only(args, "world", "x", "y", "layer", "tag", "permission");
            string tag = McpInput.Text(args, "tag");
            if (!tags.Contains(tag)) throw new ArgumentException("Tag is not an available duplicant access key: " + tag);
            string permission = McpInput.Text(args, "permission");
            if (permission != "Both" && permission != "GoLeft" && permission != "GoRight" && permission != "Neither")
                throw new ArgumentException("permission must be Both, GoLeft, GoRight or Neither");
            string previous = read(tag);
            if (previous != permission) write(tag, permission);
            string actual = read(tag);
            if (actual != permission) throw new InvalidOperationException("Door default permission did not match its readback");
            return new JObject
            {
                ["tag"] = tag,
                ["previous"] = previous,
                ["permission"] = actual,
                ["changed"] = previous != actual
            };
        }
    }
}
