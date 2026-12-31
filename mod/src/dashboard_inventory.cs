using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>从各世界原生库存索引读取存量，不扫描地图或地面物件。</summary>
    internal static class DashboardInventory
    {
        private static Dictionary<Tag, ResourceInfo> catalog;
        private static DiscoveredResources catalogOwner;
        private static int metricCacheFrame = -1;
        private static readonly Dictionary<int, double> foodCache = new Dictionary<int, double>();
        private static readonly Dictionary<int, double> batteryCache = new Dictionary<int, double>();

        internal static void Clear()
        {
            catalogOwner = null;
            catalog = null;
            metricCacheFrame = -1;
            foodCache.Clear();
            batteryCache.Clear();
        }

        /// <summary>按游戏库存看板的原生发现分类和计量方式逐世界读取库存。</summary>
        internal static JObject Read()
        {
            var catalogRows = new JArray();
            var result = new JObject { ["worlds"] = new JArray(), ["catalog"] = catalogRows };
            ClusterManager cluster = ClusterManager.Instance;
            DiscoveredResources discovered = DiscoveredResources.Instance;
            if (cluster?.WorldContainers == null || discovered == null) return result;

            catalogOwner = discovered;
            catalog = BuildCatalog();
            foreach (var item in catalog)
            {
                catalogRows.Add(new JObject {
                    ["id"] = item.Key.Name, ["name"] = item.Key.ProperNameStripLink(),
                    ["category"] = item.Value.Category.ProperNameStripLink(), ["unit"] = item.Value.Unit
                });
            }

            bool hasBatteryTracker = Game.IsDlcActiveForCurrentSave("DLC3_ID");
            var worlds = (JArray)result["worlds"];
            foreach (WorldContainer world in cluster.WorldContainers)
            {
                if (!IsVisibleWorld(world)) continue;
                WorldInventory inventory = world.worldInventory;
                bool ready = inventory?.HasValidCount == true;
                bool hasCrew = HasCrew(world);
                double sampleSeconds = GetSampleSeconds();
                double foodKcal = ready ? FoodKcal(world.id, inventory) : double.NaN;
                double batteryJ = ready && hasBatteryTracker ? BatteryJ(world.id, inventory) : double.NaN;
                var rows = new JArray();
                if (ready)
                {
                    // This native index is world-scoped. Its keys include previously registered items
                    // even after their stock reaches zero, and do not synthesize zeroes for unseen items.
                    Dictionary<Tag, float> presentItems = inventory.GetAccessibleAmounts();
                    foreach (KeyValuePair<Tag, float> present in presentItems)
                    {
                        if (!catalog.TryGetValue(present.Key, out ResourceInfo info)) continue;
                        double total = present.Value * info.Factor;
                        double amount = (hasCrew ? inventory.GetAmount(present.Key, includeRelatedWorlds: false) : 0f) * info.Factor;
                        if (!IsFiniteNonNegative(total) || !IsFiniteNonNegative(amount)) continue;
                        rows.Add(new JObject { ["id"] = present.Key.Name, ["amount"] = amount, ["total"] = total });
                    }
                }

                ClusterGridEntity entity = world.GetComponent<ClusterGridEntity>();
                worlds.Add(new JObject
                {
                    ["id"] = world.id,
                    ["name"] = entity == null ? (world.worldName ?? string.Empty) : entity.Name,
                    ["isModuleInterior"] = world.IsModuleInterior,
                    ["parentWorldId"] = world.ParentWorldId,
                    ["inventoryReady"] = ready,
                    ["hasCrew"] = hasCrew,
                    ["sampleSeconds"] = !ready || double.IsNaN(sampleSeconds) || double.IsInfinity(sampleSeconds) ? (double?)null : sampleSeconds,
                    ["foodKcal"] = IsFiniteNonNegative(foodKcal) ? (JToken)foodKcal : JValue.CreateNull(),
                    ["batteryJ"] = IsFiniteNonNegative(batteryJ) ? (JToken)batteryJ : JValue.CreateNull(),
                    ["rows"] = rows
                });
            }
            return result;
        }

        /// <summary>Reads a single fresh world-scoped monitor metric without building dashboard JSON.</summary>
        internal static bool TryReadMetric(int worldId, string metric, string itemId, out double value, out double sampleSeconds)
        {
            value = 0d;
            sampleSeconds = 0d;
            WorldContainer world = FindWorld(worldId);
            WorldInventory inventory = world?.worldInventory;
            if (!IsVisibleWorld(world) || inventory == null || !inventory.HasValidCount) return false;

            sampleSeconds = GetSampleSeconds();
            if (metric == "foodKcal")
            {
                value = FoodKcal(worldId, inventory);
                return IsFiniteNonNegative(value);
            }
            if (metric == "batteryJ")
            {
                if (!Game.IsDlcActiveForCurrentSave("DLC3_ID") || WorldResourceAmountTracker<ElectrobankTracker>.Get() == null) return false;
                value = BatteryJ(worldId, inventory);
                return IsFiniteNonNegative(value);
            }
            if (metric != "amount" && metric != "total") return false;
            if (string.IsNullOrWhiteSpace(itemId)) return false;

            ResourceInfo info = GetResourceInfo(itemId);
            if (info == null) return false;
            Dictionary<Tag, float> accessible = inventory.GetAccessibleAmounts();
            if (accessible == null) return false;
            var tag = new Tag(itemId);
            // 未在这个地点出现过的材料，原生两个 getter 均返回 0。新实物刚登记、尚未清点时不误报。
            if (!accessible.TryGetValue(tag, out float total) && inventory.GetPickupables(tag)?.Count > 0) return false;
            double nativeValue = metric == "total"
                ? total
                : (HasCrew(world) ? inventory.GetAmount(tag, includeRelatedWorlds: false) : 0f);
            value = nativeValue * info.Factor;
            return IsFiniteNonNegative(value);
        }

        /// <summary>Returns metadata for an item currently present in the game's discovered catalog.</summary>
        internal static bool TryGetItem(string itemId, out string name, out string unit)
        {
            name = null;
            unit = null;
            if (string.IsNullOrWhiteSpace(itemId) || DiscoveredResources.Instance == null) return false;
            ResourceInfo info = GetResourceInfo(itemId);
            if (info == null) return false;
            Tag tag = new Tag(itemId);
            name = tag.ProperNameStripLink();
            unit = info.Unit;
            return !string.IsNullOrWhiteSpace(name);
        }

        private static Dictionary<Tag, ResourceInfo> BuildCatalog()
        {
            var result = new Dictionary<Tag, ResourceInfo>();
            AddCategories(result, GameTags.MaterialCategories, "kg");
            AddCategories(result, GameTags.CalorieCategories, "kcal");
            AddCategories(result, GameTags.UnitCategories, "件");
            return result;
        }

        private static void AddCategories(Dictionary<Tag, ResourceInfo> items, TagSet categories, string unit)
        {
            if (categories == null || DiscoveredResources.Instance == null) return;
            foreach (Tag category in categories)
            {
                if (!DiscoveredResources.Instance.TryGetDiscoveredResourcesFromTag(category, out var tags)) continue;
                foreach (Tag tag in tags)
                {
                    if (items.ContainsKey(tag)) continue;
                    float factor = 1f;
                    if (unit == "kcal")
                    {
                        EdiblesManager.FoodInfo food = EdiblesManager.GetFoodInfo(tag.Name);
                        if (food == null) continue;
                        factor = food.CaloriesPerUnit / 1000f;
                    }
                    items.Add(tag, new ResourceInfo(category, unit, factor));
                }
            }
        }

        private static ResourceInfo GetResourceInfo(string itemId)
        {
            DiscoveredResources discovered = DiscoveredResources.Instance;
            if (catalog == null || catalogOwner != discovered)
            {
                catalogOwner = discovered;
                catalog = BuildCatalog();
            }
            Tag tag = new Tag(itemId);
            if (catalog.TryGetValue(tag, out ResourceInfo info)) return info;
            // Discovery can add resources while the save is running. Refresh only on a cache miss.
            catalog = BuildCatalog();
            return catalog.TryGetValue(tag, out info) ? info : null;
        }

        private static WorldContainer FindWorld(int worldId)
        {
            List<WorldContainer> worlds = ClusterManager.Instance?.WorldContainers;
            if (worlds == null) return null;
            foreach (WorldContainer world in worlds)
                if (world != null && world.id == worldId) return world;
            return null;
        }

        private static bool IsVisibleWorld(WorldContainer world)
        {
            return world != null && (world.IsDiscovered || world.IsModuleInterior);
        }

        private static bool HasCrew(WorldContainer world)
        {
            if (world == null) return false;
            List<MinionIdentity> identities = Components.MinionIdentities.GetWorldItems(world.id);
            if (identities == null) return false;
            foreach (MinionIdentity identity in identities)
                if (identity != null && !identity.HasTag(GameTags.Dead)) return true;
            return false;
        }

        private static double FoodKcal(int worldId, WorldInventory inventory)
        {
            RefreshMetricCache();
            if (!foodCache.TryGetValue(worldId, out double value))
            {
                RationTracker tracker = WorldResourceAmountTracker<RationTracker>.Get();
                value = tracker == null ? double.NaN : tracker.CountAmount(null, inventory) / 1000d;
                foodCache[worldId] = value;
            }
            return value;
        }

        private static double BatteryJ(int worldId, WorldInventory inventory)
        {
            RefreshMetricCache();
            if (!batteryCache.TryGetValue(worldId, out double value))
            {
                ElectrobankTracker tracker = WorldResourceAmountTracker<ElectrobankTracker>.Get();
                // Electrobank.Charge is already measured in joules, as shown by its native UI descriptor.
                value = tracker == null ? double.NaN : tracker.CountAmount(null, inventory);
                batteryCache[worldId] = value;
            }
            return value;
        }

        private static void RefreshMetricCache()
        {
            int frame = Time.frameCount;
            if (metricCacheFrame == frame) return;
            metricCacheFrame = frame;
            foodCache.Clear();
            batteryCache.Clear();
        }

        private static double GetSampleSeconds()
        {
            return GameClock.Instance == null ? double.NaN : GameClock.Instance.GetTimeAsDouble();
        }

        private static bool IsFiniteNonNegative(double value)
        {
            return !double.IsNaN(value) && !double.IsInfinity(value) && value >= 0d;
        }

        private sealed class ResourceInfo
        {
            internal Tag Category { get; }
            internal string Unit { get; }
            internal float Factor { get; }

            internal ResourceInfo(Tag category, string unit, float factor)
            {
                Category = category;
                Unit = unit;
                Factor = factor;
            }
        }
    }
}
