namespace Lila.OniMcp
{
    // 两个原版模板共用本地化名称，且都没有通用泉模板。
    internal static class McpRegolith
    {
        internal const string Mini = "expansion1::worlds/MiniRegolithMoonlet";
        internal const string Standard = "expansion1::worlds/RegolithMoonlet";

        internal static bool Protected(string id) => id == Mini || id == Standard;

        internal static string Label(string id, string name) =>
            id == Mini ? name + "（迷你版，原生特质与泉）" :
            id == Standard ? name + "（标准版，原生泉）" : name;

        internal static bool Conflict(string id, int traits, int geysers) =>
            (id == Mini && traits > 0) || (Protected(id) && geysers > 0);
    }
}
