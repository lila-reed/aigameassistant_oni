using System;
using Newtonsoft.Json.Linq;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>气压服存放柜的原生运送请求。装备、充氧和穿脱均由游戏完成。</summary>
    internal static class SuitDock
    {
        internal static JObject Inspect(JObject args, bool write)
        {
            if (write) Only(args, "world", "x", "y", "id", "request");
            else Only(args, "group", "world", "x", "y");
            int world = Int(args, "world", 0, 254);
            int x = Int(args, "x", 0, Grid.WidthInCells - 1), y = Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world ||
                ClusterManager.Instance.activeWorldId != world)
                throw new ArgumentException("Expected a visible cell in the active world");
            var go = Grid.Objects[cell, (int)ObjectLayer.Building];
            var locker = go == null ? null : go.GetComponent<SuitLocker>();
            if (locker == null || locker.smi == null || go.GetComponent<BuildingComplete>() == null ||
                go.GetComponent<KPrefabID>()?.PrefabTag.Name != SuitLockerConfig.ID)
                throw new ArgumentException("Expected a completed atmo suit dock");
            int id = go.GetComponent<KPrefabID>().InstanceID;
            var outfit = locker.GetStoredOutfit();
            if (write)
            {
                if (Int(args, "id", 1, int.MaxValue) != id || args["request"]?.Type != JTokenType.Boolean)
                    throw new ArgumentException("Expected matching dock id and boolean request");
                if (outfit != null) throw new InvalidOperationException("Suit already stored");
                if ((bool)args["request"]) locker.ConfigRequestSuit();
                else locker.ConfigNoSuit();
            }
            var smi = locker.smi;
            return new JObject {
                ["world"] = world, ["x"] = x, ["y"] = y, ["id"] = id,
                ["configured"] = smi.sm.isConfigured.Get(smi), ["requested"] = smi.sm.isWaitingForSuit.Get(smi),
                ["checkpoint"] = smi.sm.hasSuitMarker.Get(smi), ["outfit"] = outfit?.PrefabTag.Name,
                ["outfitId"] = outfit?.InstanceID, ["oxygenFraction"] = locker.OxygenAvailable,
                ["usable"] = locker.GetPartiallyChargedOutfit() != null, ["full"] = locker.GetFullyChargedOutfit() != null
            };
        }
    }
}
