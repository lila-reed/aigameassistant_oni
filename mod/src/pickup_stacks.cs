using System;
using System.Collections.Generic;
using System.Linq;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只在一次同步查询内使用。按原生轨道载荷对象查所在格，避开移动动画的旧位置。</summary>
    internal sealed class RailSnapshot
    {
        private Dictionary<int, int> locations;

        private static Dictionary<int, int> Capture()
        {
            var cells = new Dictionary<int, int>();
            var flow = Game.Instance == null ? null : Game.Instance.solidConduitFlow;
            var railCells = flow?.GetSOAInfo()?.Cells;
            if (railCells == null) return cells;
            foreach (int cell in railCells)
            {
                if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || !flow.HasConduit(cell)) continue;
                var handle = flow.GetContents(cell).pickupableHandle;
                if (!handle.IsValid()) continue;
                var item = flow.GetPickupable(handle);
                if (item != null && item.storage == null) cells[item.GetInstanceID()] = cell;
            }
            return cells;
        }

        internal int? CellOf(Pickupable item)
        {
            if (item == null || item.storage != null) return null;
            if (locations == null) locations = Capture();
            return locations.TryGetValue(item.GetInstanceID(), out int cell) ? cell : (int?)null;
        }
    }

    /// <summary>逐组核实地面瓶装物、手持物及容器库存。每项保留原生预留量和实际病菌。</summary>
    internal static class PickupStacks
    {
        private const int MaxPage = 200;

        /// <summary>只遍历指定可见世界的物品。仓内物按当前容器判定，避免读取旧坐标。</summary>
        private static IEnumerable<Pickupable> Visible(int world, RailSnapshot rails)
        {
            if (ClusterManager.Instance == null || ClusterManager.Instance.activeWorldId != world)
                throw new ArgumentException("Expected active world");
            var seen = new HashSet<int>();
            foreach (Pickupable item in Components.Pickupables.GetWorldItems(world, false))
            {
                if (item == null) continue;
                int cell = rails.CellOf(item) ?? Grid.PosToCell(item.storage == null ? item.gameObject : item.storage.gameObject);
                if (!BuriedMarkers.IsExposed(item, cell) || Grid.WorldIdx[cell] != world) continue;
                var prefab = item.GetComponent<KPrefabID>();
                if (prefab == null || prefab.InstanceID <= 0 || !seen.Add(prefab.InstanceID)) continue;
                yield return item;
            }
        }

        /// <summary>核对普通界面可标记为堆肥的目标。排除手持、加工中和预留的物品。</summary>
        private static bool CanCompost(Pickupable item, JObject disease, RailSnapshot rails)
        {
            if (rails.CellOf(item).HasValue) return false;
            if (item.storage != null)
            {
                var key = item.storage.GetComponent<KPrefabID>();
                if (key == null || (key.PrefabTag.Name != "RationBox" && key.PrefabTag.Name != "Refrigerator") ||
                    item.storage.GetComponent<BuildingComplete>() == null) return false;
            }
            if (item.ReservedAmount != 0f || item.GetComponent<Edible>() == null ||
                (bool?)disease["foodPoisoning"] != true || DebugHandler.InstantBuildMode) return false;
            var compost = item.GetComponent<Compostable>();
            return compost != null && !compost.isMarkedForCompost && compost.compostPrefab != null;
        }

        /// <summary>按预制件名筛选。省略名称时只返回散落的液体瓶，避免枚举无关物品。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "prefab", "offset", "limit");
            int world = query["world"] == null ? ClusterManager.Instance.activeWorldId : McpInput.Int(query,"world",0,254);
            int offset = McpInput.Int(query,"offset",0,int.MaxValue,0);
            int limit = McpInput.Int(query,"limit",1,MaxPage,50);
            string filter = query["prefab"] == null ? null : McpInput.Text(query,"prefab");
            var rows = new List<JObject>();
            var rails = new RailSnapshot();
            foreach (var item in Visible(world, rails))
            {
                var prefab = item.GetComponent<KPrefabID>();
                if (filter != null && filter != prefab.PrefabTag.Name) continue;
                var primary = item.GetComponent<PrimaryElement>();
                var storage = item.storage;
                if (primary == null || (filter == null && (storage != null || !primary.Element.IsLiquid))) continue;
                var owner = storage == null ? null : storage.GetComponent<KPrefabID>();
                int? railCell = rails.CellOf(item);
                int cell = railCell ?? Grid.PosToCell(storage == null ? item.gameObject : storage.gameObject);
                Grid.CellToXY(cell, out int x, out int y);
                bool rail = railCell.HasValue;
                if (rail && filter == null) continue;
                var disease = FoodAccess.ReadDisease(primary);
                var row = JObject.FromObject(new {
                    id = prefab.InstanceID, prefab = prefab.PrefabTag.Name, x, y, world,
                    location = rail ? "conveyor" : storage == null ? "ground" : storage.GetComponent<MinionIdentity>() == null ? "storage" : "carried",
                    storageOwner = owner?.PrefabTag.Name, storageId = owner?.InstanceID,
                    element = primary.ElementID.ToString(),
                    temperatureK = RoomHeat.Valid(primary.Temperature) ? (float?)primary.Temperature : null,
                    specificHeatCapacity = RoomHeat.Valid(primary.Element?.specificHeatCapacity)
                        ? (float?)primary.Element.specificHeatCapacity : null,
                    massKg = primary.Mass, reservedAmount = item.ReservedAmount, reachableCached = item.IsReachable(),
                    disease, canCompostContaminated = CanCompost(item, disease, rails),
                    markedForCompost = item.GetComponent<Compostable>()?.isMarkedForCompost
                });
                if (filter != null)
                {
                    var freshness = FoodAccess.IngredientFreshness(item.gameObject, world, cell);
                    if (freshness != null) row["freshness"] = freshness;
                }
                rows.Add(row);
            }
            var items = rows.OrderBy(row => (int)row["id"]).Skip(offset).Take(limit);
            var result = JObject.FromObject(new { world, offset, limit, total = rows.Count, items });
            if (filter != null) result["inventory"] = StackInventory.Summarize(rows);
            return result;
        }

        /// <summary>执行原生菜单的堆肥标记。游戏会替换物品实例，原编号不可再用。</summary>
        internal static JObject CompostFood(JObject args)
        {
            McpInput.Only(args,"world","x","y","id","storageId");
            int world = McpInput.Int(args,"world",0,254);
            int id = McpInput.Int(args,"id",1,int.MaxValue);
            int x = McpInput.Int(args,"x",0,Grid.WidthInCells - 1);
            int y = McpInput.Int(args,"y",0,Grid.HeightInCells - 1);
            var rails = new RailSnapshot();
            var item = Visible(world, rails).FirstOrDefault(p => p.GetComponent<KPrefabID>().InstanceID == id);
            int? storageId = args["storageId"] == null ? (int?)null : McpInput.Int(args, "storageId", 1, int.MaxValue);
            if (item == null || (item.storage != null) != storageId.HasValue ||
                (item.storage != null && item.storage.GetComponent<KPrefabID>()?.InstanceID != storageId) ||
                Grid.PosToCell(item.storage == null ? item.gameObject : item.storage.gameObject) != Grid.XYToCell(x,y))
                throw new InvalidOperationException("Expected the exact visible food and storage at this cell");
            var primary = item.GetComponent<PrimaryElement>();
            if (primary == null || !CanCompost(item, FoodAccess.ReadDisease(primary), rails))
                throw new InvalidOperationException("Expected unreserved, contaminated compostable food");
            var target = item.GetComponent<Compostable>();
            string prefab = item.GetComponent<KPrefabID>().PrefabTag.Name;
            string replacement = target.compostPrefab.GetComponent<KPrefabID>().PrefabTag.Name;
            float massKg = primary.Mass;
            AccessTools.Method(typeof(Compostable),"OnToggleCompost", Type.EmptyTypes).Invoke(target,null);
            return JObject.FromObject(new { id, x, y, world, prefab, storageId, replacement, massKg, requested = true });
        }
    }
}
