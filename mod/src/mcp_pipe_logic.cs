using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>只读逻辑线信号快照，同时供管网查询和地图复盘使用。</summary>
    internal struct LogicPipeSnapshot
    {
        internal readonly string prefab;
        internal readonly int signal;
        internal readonly bool initialized;
        internal readonly int connections;

        internal LogicPipeSnapshot(string prefab, int signal, bool initialized, int connections)
        {
            this.prefab = prefab;
            this.signal = signal;
            this.initialized = initialized;
            this.connections = connections;
        }

        internal static LogicPipeSnapshot Create(string prefab, int signal, int uninitializedSignal, int connections) =>
            new LogicPipeSnapshot(prefab, signal, signal != uninitializedSignal, connections);

        internal static void AddTo(JObject pipes, LogicPipeSnapshot? logic)
        {
            if (pipes != null && logic.HasValue) pipes["logic"] = logic.Value.ToJson();
        }

        // 端口信号和并接后的线网信号不总相同。未连线或未初始化时不能拿输入默认值推断红信号。
        internal static JObject Port(string direction, int x, int y, LogicPipeSnapshot? wire, int? device, int uninitialized)
        {
            var port = new JObject { ["direction"] = direction, ["x"] = x, ["y"] = y, ["hasWire"] = wire.HasValue };
            AddTo(port, wire);
            if (device.HasValue && device.Value != uninitialized &&
                wire.HasValue && wire.Value.initialized)
                port["deviceSignal"] = device.Value;
            return port;
        }

        internal JObject ToJson() => new JObject
        {
            ["prefab"] = prefab,
            ["signal"] = signal,
            ["initialized"] = initialized
        };
    }
}
