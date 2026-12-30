using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>通过 Uprootable 原生订单标记已发现世界中的野生植物。</summary>
    internal static class WildUproot
    {
        /// <summary>下达与玩家铲除野生植物等价的延迟订单，不即时移除实体或生成种子。</summary>
        internal static JObject Order(JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args, "world", "x", "y", "id");

            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int id = McpInput.Int(args, "id", 1, int.MaxValue);
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell) ||
                ClusterManager.Instance == null || ClusterManager.Instance.activeWorldId != world)
                throw new InvalidOperationException("Expected a visible cell in the active world");
            if (SandboxCommands.Enabled || DebugHandler.InstantBuildMode)
                throw new InvalidOperationException("Wild uproot orders are disabled in sandbox or instant-build mode");

            GameObject plant = FindPlant(cell, world, id);
            if (plant == null)
                throw new InvalidOperationException("The specified plant id is not the plant at the visible target cell");
            // 种植箱锚点通常在植株下方，必须按实际占用关系排除栽培实例。
            if (Components.PlantablePlots.GetItems(world).Any(p => p != null && p.Occupant == plant))
                throw new InvalidOperationException("Wild uprooting does not target planter occupants");
            KPrefabID prefab = plant.GetComponent<KPrefabID>();
            Uprootable uprootable = plant.GetComponent<Uprootable>();
            if (prefab == null || prefab.InstanceID != id || prefab.PrefabTag == Tag.Invalid || uprootable == null)
                throw new InvalidOperationException("The specified entity is not an uprootable plant");
            if (uprootable.IsMarkedForUproot)
                throw new InvalidOperationException("The specified plant already has an uproot order");
            HarvestDesignatable harvest = plant.GetComponent<HarvestDesignatable>();
            if (harvest != null && harvest.MarkedForHarvest)
                throw new InvalidOperationException("The specified plant already has a harvest order");
            if (!uprootable.CanUproot())
                throw new InvalidOperationException("The native plant state does not allow uprooting");

            // Native planter removal delegates to this same method. It marks work for a duplicant and leaves
            // the plant in place until that work completes.
            uprootable.MarkForUproot();
            if (!uprootable.IsMarkedForUproot)
                throw new InvalidOperationException("The game did not accept the native uproot order");

            return new JObject
            {
                ["action"] = "uproot_wild_ordered",
                ["world"] = world,
                ["x"] = x,
                ["y"] = y,
                ["id"] = id,
                ["plant"] = prefab.PrefabTag.Name,
                ["canUproot"] = uprootable.CanUproot(),
                ["isMarkedForUproot"] = uprootable.IsMarkedForUproot,
                ["ordered"] = true
            };
        }

        private static GameObject FindPlant(int cell, int world, int id)
        {
            GameScenePartitioner partitioner = GameScenePartitioner.Instance;
            if (partitioner == null || partitioner.plants == null)
                throw new InvalidOperationException("Native plant index is unavailable");

            Grid.CellToXY(cell, out int x, out int y);
            var entries = new List<ScenePartitionerEntry>();
            partitioner.GatherEntries(x, y, 1, 1, partitioner.plants, entries);
            GameObject match = null;
            foreach (ScenePartitionerEntry entry in entries)
            {
                KPrefabID candidateId = entry.obj as KPrefabID;
                GameObject candidate = candidateId == null ? null : candidateId.gameObject;
                if (candidate == null || !candidate.activeInHierarchy || candidateId.InstanceID != id) continue;
                int candidateCell = Grid.PosToCell(candidate.transform.GetPosition());
                if (!Grid.IsWorldValidCell(candidateCell) || Grid.WorldIdx[candidateCell] != world ||
                    !Grid.IsVisible(candidateCell) || candidateCell != cell) continue;
                if (match != null && match != candidate)
                    throw new InvalidOperationException("Plant id is ambiguous at the target cell");
                match = candidate;
            }
            return match;
        }
    }
}
