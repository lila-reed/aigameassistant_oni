using System;
using System.Collections.Generic;
using System.Linq;
using Klei.AI;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>Returns a visibility-limited snapshot of edible items and native access signals.</summary>
    internal static class FoodAccess
    {
        private const int DefaultPageSize = 50;
        private const int MaximumPageSize = 200;

        /// <summary>Reads visible food in the active world. The query accepts group, world, offset and limit.</summary>
        internal static JObject Read(JObject query)
        {
            query = query ?? new JObject();
            McpInput.Only(query, "group", "world", "offset", "limit");
            if (McpInput.Text(query, "group") != "food_access") throw new ArgumentException("group must be food_access");

            ClusterManager cluster = ClusterManager.Instance;
            if (cluster == null || cluster.activeWorld == null) throw new InvalidOperationException("No active game world");
            int activeWorld = cluster.activeWorldId;
            int world = query["world"] == null ? activeWorld : McpInput.Int(query, "world", 0, 254);
            if (world != activeWorld) throw new ArgumentException("food_access only supports the active world");
            int offset = McpInput.Int(query, "offset", 0, int.MaxValue, 0);
            int limit = McpInput.Int(query, "limit", 1, MaximumPageSize, DefaultPageSize);

            // 跟随原生可食用实体表。储物内部的物品使用容器当前位置，先核查可见性再解析状态。
            var rowsById = new Dictionary<int, JObject>();
            var rails = new RailSnapshot();
            foreach (var edible in Components.Edibles)
            {
                if (edible == null) continue;
                var pickup = edible.GetComponent<Pickupable>();
                if (pickup == null) continue;
                var storage = pickup.storage;
                var owner = storage == null ? null : storage.gameObject;
                int? railCell = rails.CellOf(pickup);
                int cell = railCell ?? Grid.PosToCell(owner == null ? edible.gameObject : owner);
                if (!BuriedMarkers.IsExposed(pickup, cell) || Grid.WorldIdx[cell] != activeWorld) continue;
                int x, y;
                Grid.CellToXY(cell, out x, out y);
                bool carried = owner != null && owner.GetComponent<MinionIdentity>() != null;
                string location = railCell.HasValue ? "conveyor" :
                    owner == null ? "ground" : carried ? "duplicant_inventory" : "storage";
                AddFood(rowsById, edible.gameObject, activeWorld, x, y, location, owner,
                    owner == null || carried ? (bool?)false : IsProductionStorage(owner));
            }

            List<JObject> ordered = rowsById.Values.OrderBy(row => (int)row["id"]).ToList();
            var items = new JArray(ordered.Skip(offset).Take(limit));
            Survey.AddGroundAccess(items);
            return new JObject
            {
                ["group"] = "food_access",
                ["world"] = activeWorld,
                ["scope"] = "visible cells in active world; current snapshot",
                ["total"] = ordered.Count,
                ["totalVisibleFoodInstances"] = ordered.Count,
                ["offset"] = offset,
                ["limit"] = limit,
                ["items"] = items,
                ["limitations"] = "Group cache includes sweepers. Conveyor cargo and items held by SolidTransferArm are in transit. Ground only: permittedGroundPickup tests visible pickup stances for permitted crew. Null is unknown. Check chore rules, storage, reservations and hazards separately."
            };
        }

        /// <summary>Adds one visible edible instance, using its native instance ID to deduplicate stacks.</summary>
        private static void AddFood(Dictionary<int, JObject> output, GameObject item, int world, int x, int y,
            string location, GameObject owner, bool? productionStorage)
        {
            if (item == null) return;
            Pickupable pickup = item.GetComponent<Pickupable>();
            Edible edible = item.GetComponent<Edible>();
            PrimaryElement primary = item.GetComponent<PrimaryElement>();
            if (pickup == null || edible == null || primary == null) return;

            KPrefabID prefab = item.GetComponent<KPrefabID>();
            int id = prefab == null ? item.GetInstanceID() : prefab.InstanceID;
            if (id <= 0 || output.ContainsKey(id)) return;

            KPrefabID ownerPrefab = owner == null ? null : owner.GetComponent<KPrefabID>();
            Rottable.Instance rot = item.GetSMI<Rottable.Instance>();
            bool? nativeNonRotting = null;
            bool? nativeFoodCanRot = null;
            try
            {
                var foodInfo = edible.FoodInfo;
                if (foodInfo != null)
                {
                    nativeFoodCanRot = foodInfo.CanRot;
                    nativeNonRotting = !foodInfo.CanRot;
                }
            }
            catch { }
            bool? eatChoreAllowed = null;
            try { eatChoreAllowed = pickup.isChoreAllowedToPickup(Db.Get().ChoreTypes.Eat); }
            catch { }

            JObject freshness = ReadFreshness(item, rot);
            if (rot != null && nativeFoodCanRot == true)
                AddPreservationConditions(freshness, item, rot, world, Grid.XYToCell(x, y));
            JObject disease = ReadDisease(primary);
            bool? reachable = null;
            try { reachable = pickup.IsReachable(); }
            catch { }

            output[id] = new JObject
            {
                ["id"] = id,
                ["prefab"] = prefab == null ? item.name : prefab.PrefabTag.Name,
                ["world"] = world,
                ["x"] = x,
                ["y"] = y,
                ["location"] = location,
                ["massKg"] = primary.Mass,
                ["temperatureK"] = primary.Temperature,
                ["caloriesKcal"] = edible.Calories / 1000f,
                ["edibleComponent"] = true,
                ["permittedDuplicantIds"] = prefab == null ? JValue.CreateNull() : ConsumableRules.Permitted(world, prefab.PrefabTag.Name),
                ["nativeEatChoreAllowed"] = eatChoreAllowed.HasValue ? (JToken)eatChoreAllowed.Value : JValue.CreateNull(),
                ["nativeEatPermissionMeaning"] = "Pickupable.isChoreAllowedToPickup(Eat); does not evaluate a specific duplicant's diet",
                ["canNavigateToByAnyDuplicantCached"] = reachable.HasValue ? (JToken)reachable.Value : JValue.CreateNull(),
                ["navigationMeaning"] = "Pickupable.IsReachable includes sweeper reach. For people check permittedGroundPickup and navigation with pickupId.",
                ["reservedAmount"] = pickup.ReservedAmount,
                ["storageOwnerId"] = ownerPrefab == null ? (JToken)JValue.CreateNull() : new JValue(ownerPrefab.InstanceID),
                ["storageOwnerPrefab"] = ownerPrefab == null ? (JToken)JValue.CreateNull() : new JValue(ownerPrefab.PrefabTag.Name),
                ["productionStorage"] = productionStorage.HasValue ? (JToken)productionStorage.Value : JValue.CreateNull(),
                ["productionOccupied"] = null,
                ["productionOccupiedMeaning"] = "Unknown: native reserved amount does not identify the reserving chore or producer",
                ["nativeNonRotting"] = nativeNonRotting.HasValue ? (JToken)new JValue(nativeNonRotting.Value) : JValue.CreateNull(),
                ["nativeFoodCanRot"] = nativeFoodCanRot.HasValue ? (JToken)new JValue(nativeFoodCanRot.Value) : JValue.CreateNull(),
                ["nonRottingEvidence"] = nativeNonRotting.HasValue ? "Edible.FoodInfo.CanRot from the native food configuration" : "native FoodInfo configuration unavailable",
                ["freshness"] = freshness,
                ["disease"] = disease
            };
        }

        /// <summary>Classifies only known production buffers; other storage ownership remains unknown.</summary>
        private static bool? IsProductionStorage(GameObject owner)
        {
            if (owner == null) return null;
            if (owner.GetComponent<ComplexFabricator>() != null || owner.GetComponent<ElementConverter>() != null ||
                owner.GetComponent<FoodDehydrator>() != null || owner.GetComponent<FoodSmoker>() != null)
                return true;
            if (owner.GetComponent<Refrigerator>() != null || owner.GetComponent<FoodStorage>() != null)
                return false;
            return null;
        }

        /// <summary>Reads native rot state and remaining rot amount without advancing the state machine.</summary>
        private static JObject ReadFreshness(GameObject item, Rottable.Instance rot)
        {
            if (rot == null)
                return new JObject { ["state"] = "unknown", ["remainingRotFraction"] = null, ["preserveTemperatureK"] = null, ["rotTemperatureK"] = null };
            string state = "unknown";
            try
            {
                KPrefabID prefab = item.GetComponent<KPrefabID>();
                if (prefab != null && prefab.HasTag(GameTags.RotModifierTags.Fresh)) state = "fresh";
                else if (prefab != null && prefab.HasTag(GameTags.RotModifierTags.Stale)) state = "stale";
                else if (rot.RotValue <= 0f) state = "spoiled";
            }
            catch { }
            double? fraction = null;
            try
            {
                double raw = rot.RotConstitutionPercentage;
                if (!double.IsNaN(raw) && !double.IsInfinity(raw)) fraction = raw;
            }
            catch { }
            return new JObject
            {
                ["state"] = state,
                ["remainingRotFraction"] = fraction.HasValue ? (JToken)new JValue(fraction.Value) : JValue.CreateNull(),
                ["preserveTemperatureK"] = rot.PreserveTemperature,
                ["rotTemperatureK"] = rot.RotTemperature
            };
        }

        /// <summary>零千卡食材可能没有 Edible。按实际腐败组件判读，不反推是否准吃或可堆肥。</summary>
        internal static JObject IngredientFreshness(GameObject item, int world, int cell)
        {
            var rot = item.GetSMI<Rottable.Instance>();
            if (rot == null) return null;
            var freshness = ReadFreshness(item, rot);
            AddPreservationConditions(freshness, item, rot, world, cell);
            return freshness;
        }

        /// <summary>物品的模拟位置与当前取货格一致时才附加温区和气氛，避免轨道、搬运和库存残留坐标。</summary>
        private static void AddPreservationConditions(JObject freshness, GameObject item, Rottable.Instance rot, int world, int position)
        {
            int cell = Grid.PosToCell(item);
            if (cell != position || !Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell)) return;
            freshness["refrigeration"] = Rottable.RefrigerationLevel(rot).ToString();
            int above = Grid.CellAbove(cell);
            if (Grid.IsWorldValidCell(above) && Grid.WorldIdx[above] == world && Grid.IsVisible(above))
                freshness["atmosphere"] = Rottable.AtmosphereQuality(rot).ToString();
        }

        /// <summary>Reports primary-element disease ID and germs, identifying food-poisoning germs when known.</summary>
        internal static JObject ReadDisease(PrimaryElement primary)
        {
            int count = primary.DiseaseCount;
            if (count <= 0) return new JObject { ["germId"] = null, ["germCount"] = 0, ["foodPoisoning"] = false };
            byte index = primary.DiseaseIdx;
            var diseases = Db.Get().Diseases;
            if (index >= diseases.resources.Count)
                return new JObject { ["germId"] = null, ["germCount"] = count, ["foodPoisoning"] = null };
            Disease disease = diseases.resources[index];
            bool? foodPoisoning = disease == null || diseases.FoodGerms == null ? (bool?)null : disease.Id == diseases.FoodGerms.Id;
            return new JObject
            {
                ["germId"] = disease == null ? (JToken)JValue.CreateNull() : new JValue(disease.Id.ToString()),
                ["germCount"] = count,
                ["foodPoisoning"] = foodPoisoning.HasValue ? (JToken)foodPoisoning.Value : JValue.CreateNull()
            };
        }
    }
}
