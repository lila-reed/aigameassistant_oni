namespace Lila.OniMcp
{
    /// <summary>只补充原生位置规则无法覆盖的火箭控制台世界约束。</summary>
    internal static class BuildingWorldCompatibility
    {
        private const string RocketControlStation = "RocketControlStation";

        /// <summary>依据目标格真实所属世界检查火箭控制台位置。</summary>
        internal static bool IsCompatible(BuildingDef def, int cell, out string reason)
        {
            reason = null;
            if (def == null || def.PrefabID != RocketControlStation) return true;
            var cluster = ClusterManager.Instance;
            var world = cluster == null || !Grid.IsWorldValidCell(cell)
                ? null : cluster.GetWorld(Grid.WorldIdx[cell]);
            bool compatible = BuildingWorldCompatibilityRules.IsCompatible(def.PrefabID, world != null && world.IsModuleInterior);
            if (!compatible) reason = "RocketControlStation requires a rocket module interior";
            return compatible;
        }
    }
}
