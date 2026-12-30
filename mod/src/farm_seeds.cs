using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>查询可见的普通种子和已鉴定变异种子库存。</summary>
    internal static partial class Farm
    {
        private const int DefaultSeedPageSize = 50;
        private const int MaximumSeedPageSize = 200;

        /// <summary>按作物与已鉴定亚种分组，分页返回当前可见种子实例。</summary>
        internal static JObject Seeds(JObject query)
        {
            query = query ?? new JObject();
            McpInput.Only(query, "group", "world", "seed", "offset", "limit");
            if (McpInput.Text(query, "group") != "plant_seeds") throw new ArgumentException("group must be plant_seeds");
            ClusterManager cluster = ClusterManager.Instance;
            if (cluster == null || cluster.activeWorld == null) throw new InvalidOperationException("No active game world");
            int world = query["world"] == null ? cluster.activeWorldId : McpInput.Int(query, "world", 0, 254);
            if (world != cluster.activeWorldId) throw new ArgumentException("plant_seeds only supports the active world");
            string seedFilter = query["seed"] == null ? null : McpInput.Text(query, "seed");
            int offset = McpInput.Int(query, "offset", 0, int.MaxValue, 0);
            int limit = McpInput.Int(query, "limit", 1, MaximumSeedPageSize, DefaultSeedPageSize);

            var groups = new Dictionary<string, SeedGroup>(StringComparer.Ordinal);
            var seenItems = new HashSet<int>();
            var rails = new RailSnapshot();
            PlantSubSpeciesCatalog catalog = PlantSubSpeciesCatalog.Instance;
            // 原生 Pickupable 集合按世界索引，也包含 Storage 内物品。cachedCell 随所属 Storage 位置维护，
            // 因此单次遍历即可避免逐格扫描所有层，也不会把同一件容器物品重复计数。
            foreach (Pickupable pickup in Components.Pickupables.GetWorldItems(world, false))
            {
                if (pickup == null) continue;
                int cell = pickup.cachedCell;
                if (!BuriedMarkers.IsExposed(pickup, cell) || Grid.WorldIdx[cell] != world) continue;
                AddSeed(groups, seenItems, catalog, pickup.gameObject, seedFilter, rails);
            }

            List<SeedGroup> ordered = groups.Values.OrderBy(g => g.SeedId, StringComparer.Ordinal)
                .ThenBy(g => g.Kind, StringComparer.Ordinal).ThenBy(g => g.SubspeciesId, StringComparer.Ordinal).ToList();
            var items = new JArray(ordered.Skip(offset).Take(limit).Select(ToJson));
            return new JObject
            {
                ["group"] = "plant_seeds",
                ["world"] = world,
                ["seedFilter"] = seedFilter,
                ["scope"] = "visible active-world ground and visible-owner storage snapshot",
                ["totalGroups"] = ordered.Count,
                ["offset"] = offset,
                ["limit"] = limit,
                ["items"] = items,
                ["limitations"] = "Buried seeds, rail cargo, sweeper-held seeds and unidentified mutants are omitted. Reachability is cached. Unreserved units count only entire unreserved reachable stacks outside duplicant inventory. Check actual access and delivery before relying on them."
            };
        }

        /// <summary>加入一个可见种子实例；未鉴定变异种子不进入结果或泄露其亚种信息。</summary>
        private static void AddSeed(Dictionary<string, SeedGroup> groups, HashSet<int> seenItems,
            PlantSubSpeciesCatalog catalog, GameObject item, string seedFilter, RailSnapshot rails)
        {
            if (item == null) return;
            Pickupable pickup = item.GetComponent<Pickupable>();
            PlantableSeed seed = item.GetComponent<PlantableSeed>();
            PrimaryElement primary = item.GetComponent<PrimaryElement>();
            KPrefabID prefab = item.GetComponent<KPrefabID>();
            if (pickup == null || seed == null || primary == null || prefab == null) return;
            if (prefab.HasTag(GameTags.UnidentifiedSeed) || rails.CellOf(pickup).HasValue ||
                (pickup.storage != null && pickup.storage.GetComponent<SolidTransferArm>() != null)) return;
            string seedId = prefab.PrefabTag.Name;
            if (seedFilter != null && !string.Equals(seedId, seedFilter, StringComparison.Ordinal)) return;
            int instanceId = prefab.InstanceID > 0 ? prefab.InstanceID : item.GetInstanceID();
            if (!seenItems.Add(instanceId)) return;

            string plantId = seed.PlantID.Name;
            MutantPlant mutant = item.GetComponent<MutantPlant>();
            bool isOriginal = mutant == null || mutant.IsOriginal;
            string kind = "ordinary";
            string subspeciesId = null;
            string[] mutations = new string[0];
            if (isOriginal && catalog != null)
            {
                PlantSubSpeciesCatalog.SubSpeciesInfo original;
                if (catalog.GetOriginalSubSpecies(seed.PlantID, out original) && original.IsValid)
                    subspeciesId = original.ID.Name;
            }
            else if (!isOriginal)
            {
                if (!mutant.IsIdentified || catalog == null || !catalog.IsSubSpeciesIdentified(mutant.SubSpeciesID)) return;
                PlantSubSpeciesCatalog.SubSpeciesInfo info = catalog.GetSubSpecies(seed.PlantID, mutant.SubSpeciesID);
                if (!info.IsValid) return;
                kind = "mutant";
                subspeciesId = info.ID.Name;
                mutations = info.mutationIDs == null ? new string[0] : info.mutationIDs.ToArray();
            }

            string groupKey = seedId + "|" + kind + "|" + (subspeciesId ?? "");
            SeedGroup group;
            if (!groups.TryGetValue(groupKey, out group))
            {
                group = new SeedGroup { SeedId = seedId, PlantId = plantId, Kind = kind,
                    KnownSeedCategories = new[] { GameTags.CropSeed, GameTags.WaterSeed, GameTags.LargeSeed, GameTags.BackwallSeed }
                        .Where(tag => prefab.HasTag(tag)).Select(tag => tag.Name).ToArray(),
                    SubspeciesId = subspeciesId, Mutations = mutations };
                groups.Add(groupKey, group);
            }
            group.VisibleInstances++;
            group.VisibleUnits += Math.Max(0f, primary.Units);
            try
            {
                if (pickup.IsReachable())
                {
                    group.ReachableInstances++;
                    if (pickup.ReservedAmount == 0f && (pickup.storage == null || pickup.storage.GetComponent<MinionIdentity>() == null))
                        group.UnreservedReachableUnits += Math.Max(0f, primary.Units);
                }
            }
            catch { }
        }

        /// <summary>序列化可见库存和组内原生缓存可达性。</summary>
        private static JObject ToJson(SeedGroup group)
        {
            return new JObject
            {
                ["seedId"] = group.SeedId,
                ["plantId"] = group.PlantId,
                ["knownSeedCategories"] = new JArray(group.KnownSeedCategories),
                ["kind"] = group.Kind,
                ["subspeciesId"] = group.SubspeciesId == null ? (JToken)JValue.CreateNull() : new JValue(group.SubspeciesId),
                ["mutationIds"] = group.Kind == "mutant" ? new JArray(group.Mutations) : new JArray(),
                ["visibleUnits"] = group.VisibleUnits,
                ["visibleInstances"] = group.VisibleInstances,
                ["reachableInstances"] = group.ReachableInstances,
                ["unreservedReachableUnits"] = group.UnreservedReachableUnits,
                ["canReachAnyVisibleSeed"] = group.ReachableInstances > 0
            };
        }

        /// <summary>一个种子 ID 与已知亚种组的可见库存汇总。</summary>
        private sealed class SeedGroup
        {
            internal string SeedId;
            internal string PlantId;
            internal string[] KnownSeedCategories;
            internal string Kind;
            internal string SubspeciesId;
            internal string[] Mutations;
            internal int VisibleInstances;
            internal int ReachableInstances;
            internal double UnreservedReachableUnits;
            internal double VisibleUnits;
        }
    }
}
