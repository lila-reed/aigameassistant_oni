using System;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>读取和修改玩家的全局自动消毒开关，不改变阈值或设备单独许可。</summary>
    internal static class DisinfectionSettings
    {
        private const string GROUP_ID = "disinfection";

        /// <summary>验证全局查询的严格字段并返回原生全局开关状态。</summary>
        internal static JObject Read(JObject query, bool enabled)
        {
            Only(query, "group");
            if (Text(query, "group") != GROUP_ID) throw new ArgumentException("group must be " + GROUP_ID);
            return new JObject { ["enabled"] = enabled };
        }

        /// <summary>共享严格参数检查、写入及回读逻辑，供离线合约注入状态读写器。</summary>
        internal static JObject Set(JObject args, Func<bool> read, Action<bool> write)
        {
            Only(args, "enabled");
            if (args["enabled"]?.Type != JTokenType.Boolean) throw new ArgumentException("enabled must be boolean");
            if (read == null) throw new ArgumentNullException(nameof(read));
            if (write == null) throw new ArgumentNullException(nameof(write));

            bool requested = (bool)args["enabled"];
            bool previous = read();
            if (previous != requested) write(requested);
            bool actual = read();
            if (actual != requested) throw new InvalidOperationException("Global auto-disinfection setting did not persist");
            return new JObject { ["enabled"] = actual, ["changed"] = actual != previous };
        }
    }
}
