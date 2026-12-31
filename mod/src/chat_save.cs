using System;
using System.IO;
using HarmonyLib;

namespace Lila.OniMcp
{
    /// <summary>原版 SaveGame.GameInfo 会跳过不认识的 JSON 字段。无需自定义序列化组件。</summary>
    [HarmonyPatch(typeof(SaveGame), nameof(SaveGame.GetSaveHeader))]
    internal static class ChatSave
    {
        /// <summary>在原版写入文件前同步更新 UTF-8 字节长度，异常时沿用原版结果。</summary>
        private static void Postfix(ref byte[] __result, ref SaveGame.Header header)
        {
            try
            {
                if (Mod.Bridge == null || header.headerVersion != 1) return;
                var bridge = Mod.Bridge;
                var bytes = bridge.identity.Attach(__result, SaveGame.Instance?.BaseName, GameClock.Instance?.GetTimeAsDouble());
                bytes = bridge.chat.Attach(bytes);
                bytes = StockMonitor.Rules.Attach(bytes);
                header.headerSize = bytes.Length;
                __result = bytes;
            }
            catch (Exception error) { UnityEngine.Debug.LogWarning("[Lila.OniMcp] Chat save failed: " + error.GetType().Name); }
        }
    }

    /// <summary>只在实际加载成功时读取指定原文件，避免浏览存档列表和自动存档重定向干扰。</summary>
    [HarmonyPatch(typeof(SaveLoader), "Load", new[] { typeof(string) })]
    internal static class ChatLoad
    {
        /// <summary>限定额外读取大小，消息故障不影响游戏初始化。</summary>
        private static void Postfix(string filename, bool __result)
        {
            var chat = Mod.Bridge?.chat;
            if (chat == null) return;
            chat.Clear();
            StockMonitor.Clear();
            Mod.Bridge?.identity.ClearSave();
            RollbackGame.LoadingFile(filename,__result);
            if (!__result) return;
            try
            {
                using (var file = new BinaryReader(File.OpenRead(filename)))
                {
                    file.ReadUInt32();
                    int size = file.ReadInt32();
                    if (size <= 0 || size > 1024 * 1024 || file.ReadUInt32() != 1) return;
                    file.ReadInt32();
                    byte[] header = file.ReadBytes(size);
                    chat.Restore(header);
                    Mod.Bridge?.identity.Loaded(header, SaveGame.Instance?.BaseName);
                    StockMonitor.Rules.Restore(header);
                    UnityEngine.Debug.Log("[Lila.OniMcp] Restored messages=" + chat.Entries.Count);
                }
            }
            catch (Exception error) { UnityEngine.Debug.LogWarning("[Lila.OniMcp] Chat load skipped: " + error.GetType().Name); }
        }
    }
}
