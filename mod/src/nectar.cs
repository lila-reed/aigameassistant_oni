using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    internal static partial class Habitat
    {
        /// <summary>枝头照度决定产能。树干暂存、采集条件与管道状态分别回读。</summary>
        private static void AddNectarTree(GameObject go, int cell, int world, JObject row)
        {
            if (go.GetSMI<SpaceTreeBranch.Instance>() is SpaceTreeBranch.Instance branch && branch.def != null)
            {
                var light = new JObject
                {
                    ["fullyGrown"] = branch.IsBranchFullyGrown,
                    ["lux"] = branch.CurrentAmountOfLux,
                    ["optimalLux"] = branch.def.OPTIMAL_LUX_LEVELS
                };
                float factor = branch.Productivity;
                if (HabitatMath.Finite(factor)) light["lightFactor"] = factor;
                row["nectarBranch"] = light;
                return;
            }
            var tree = go.GetSMI<SpaceTreePlant.Instance>();
            var storage = go.GetComponent<Storage>();
            if (tree == null || tree.def == null || storage == null) return;

            var result = new JObject
            {
                ["mature"] = tree.IsMature,
                ["readyForHarvest"] = tree.IsReadyForHarvest,
                ["pipingEnabled"] = tree.IsPipingEnabled,
                ["nectarKg"] = storage.GetMassAvailable(SimHashes.SugarWater),
                ["capacityKg"] = storage.capacityKg,
                ["wild"] = tree.IsWildPlanted,
                ["optimalSeconds"] = tree.OptimalProductionDuration
            };
            row["nectarTree"] = result;
            int output = Grid.OffsetCell(cell, SpaceTreeConfig.OUTPUT_CONDUIT_CELL_OFFSET);
            if (Visible(output, world) && go.GetComponent<ConduitDispenser>() != null)
            {
                Grid.CellToXY(output, out int x, out int y);
                result["outputX"] = x;
                result["outputY"] = y;
                result["pipeConnected"] = tree.HasPipeConnected;
            }
            var grower = go.GetSMI<PlantBranchGrower.Instance>();
            if (!tree.IsMature || grower == null) return;
            var branches = grower.GetExistingBranches();
            // 缺一段可见性就不给整树合计，避免把局部值当成全部枝头。
            if (branches == null || branches.Length != tree.BranchCount ||
                branches.Any(b => b == null || !Visible(Grid.PosToCell(b), world) || !PlantExposed(b, Grid.PosToCell(b)))) return;
            var ids = new JArray();
            foreach (var b in branches)
            {
                var id = b.GetComponent<KPrefabID>();
                if (id == null || b.GetSMI<SpaceTreeBranch.Instance>() == null) return;
                ids.Add(id.InstanceID);
            }
            result["branchIds"] = ids;
            float potential = tree.GetProductionSpeed();
            if (HabitatMath.Finite(potential)) result["branchFactor"] = potential;
        }
    }
}
