using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    internal static partial class Habitat
    {
        /// <summary>可收获物与原生植物空间索引互补。塔藻根和部分母株本身没有 Harvestable。</summary>
        internal static IEnumerable<GameObject> PlantObjects(EntityFilter filter)
        {
            var seen = new HashSet<int>();
            foreach (Harvestable harvest in Components.Harvestables)
                if (harvest != null && seen.Add(harvest.gameObject.GetInstanceID())) yield return harvest.gameObject;

            var partitioner = GameScenePartitioner.Instance;
            var worlds = ClusterManager.Instance?.WorldContainers;
            if (partitioner == null || partitioner.plants == null || worlds == null) yield break;
            var entries = new List<ScenePartitionerEntry>();
            foreach (var world in worlds)
            {
                if (world == null || !world.IsDiscovered || !filter.Includes(world.id) || world.Width <= 0 || world.Height <= 0) continue;
                entries.Clear();
                var offset = world.WorldOffset;
                partitioner.GatherEntries(offset.x, offset.y, world.Width, world.Height, partitioner.plants, entries);
                foreach (var entry in entries)
                {
                    var key = entry.obj as KPrefabID;
                    if (key == null || !seen.Add(key.gameObject.GetInstanceID())) continue;
                    var plant = key.gameObject;
                    if (plant.GetComponent<WiltCondition>() != null || plant.GetComponent<Growing>() != null ||
                        plant.GetComponent<TemperatureVulnerable>() != null) yield return plant;
                }
            }
        }

        /// <summary>只读明露植株。采集物埋入固体时等挖开后再查。</summary>
        internal static bool PlantExposed(GameObject go, int cell)
        {
            if (go == null || !go.activeInHierarchy || go.HasTag(GameTags.Entombed)) return false;
            return go.GetComponent<BasicForagePlantPlanted>() == null ||
                (!Grid.Solid[cell] && go.GetComponent<Harvestable>() != null);
        }

        /// <summary>复用房间植物读数。实体查询的根株可以在房外，仍须同星体、已揭示、未被掩埋。</summary>
        internal static void AddPlantDetails(GameObject go, int cell, JObject row)
        {
            int world = Grid.WorldIdx[cell];
            var area = new HashSet<int> { cell };
            var root = go.GetSMI<SeaTreeBranch.Instance>()?.Root ?? go.GetSMI<VineBranch.Instance>()?.Mother;
            if (root != null)
            {
                int anchor = Grid.PosToCell(root);
                if (Visible(anchor, world) && PlantExposed(root, anchor)) area.Add(anchor);
            }
            var plant = PlantRecord(go, world, area).Json;
            foreach (var prop in plant.Properties())
                if (prop.Name != "name" && prop.Name != "kind" && prop.Name != "speciesId" && row.Property(prop.Name) == null)
                    row[prop.Name] = prop.Value;
        }
    }
}
