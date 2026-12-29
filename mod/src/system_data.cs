using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;

namespace Lila.OniMcp
{
    /// <summary>读取游戏系统管理器中的轻量、可分页数据。</summary>
    internal static class SystemData
    {
        /// <summary>读档即暂停时游戏可能尚未统计库存。不得把未初始化的空表解读为真的缺料。</summary>
        internal static bool InventoryReady => ClusterManager.Instance?.activeWorld?.worldInventory?.HasValidCount == true;

        /// <summary>支持的查询组。</summary>
        public static readonly string[] GROUPS = { "worlds", "resources", "world_resources", "research", "rooms", "schedules", "alerts" };

        /// <summary>读取指定系统数据组。数组结果统一返回 total、offset、limit、items。</summary>
        public static JObject Read(string group, int offset, int limit)
        {
            if (offset < 0) throw new ArgumentOutOfRangeException(nameof(offset));
            if (limit < 1 || limit > 200) throw new ArgumentOutOfRangeException(nameof(limit), "limit 必须在 1 到 200 之间。");
            if (group == null || !GROUPS.Contains(group)) throw new ArgumentException("未知数据组，可用组：" + string.Join(", ", GROUPS), nameof(group));

            if (group == "worlds") return Page(group, offset, limit, GetWorlds());
            if (group == "resources") return Page(group, offset, limit, GetResources(null));
            if (group == "world_resources")
            {
                var page = Page(group, offset, limit, GetResources(GetActiveWorldId()));
                page["inventoryReady"] = InventoryReady;
                return page;
            }
            if (group == "research") return Page(group, offset, limit, GetResearch());
            if (group == "rooms") return Page(group, offset, limit, GetRooms());
            if (group == "schedules") return Page(group, offset, limit, GetSchedules());
            if (group == "alerts") return Page(group, offset, limit, GetAlerts());
            throw new ArgumentException("未知数据组。", nameof(group));
        }

        /// <summary>复制星图中已注册世界的基本资料，不遍历格子。</summary>
        private static List<JObject> GetWorlds()
        {
            var result = new List<JObject>();
            var cluster = ClusterManager.Instance;
            if (cluster == null || cluster.WorldContainers == null) return result;
            foreach (WorldContainer world in cluster.WorldContainers)
            {
                if (world == null) continue;
                result.Add(new JObject
                {
                    ["id"] = world.id,
                    ["name"] = world.worldName ?? string.Empty,
                    ["type"] = world.worldType ?? string.Empty,
                    ["isStart"] = world.IsStartWorld,
                    ["isDiscovered"] = world.IsDiscovered,
                    ["isModuleInterior"] = world.IsModuleInterior,
                    ["parentWorldId"] = world.ParentWorldId,
                    ["width"] = world.Width,
                    ["height"] = world.Height,
                    ["offsetX"] = world.WorldOffset.x,
                    ["offsetY"] = world.WorldOffset.y,
                    ["biomes"] = new JArray(world.Biomes ?? new List<string>()),
                    ["traits"] = new JArray(world.WorldTraitIds ?? new List<string>())
                });
            }
            return result.OrderBy(item => (int)item["id"]).ToList();
        }

        /// <summary>按标签监视固定资源，避免库存排序变化影响规则。</summary>
        internal static JObject Resource(string tag, bool local)
        {
            var amounts = local ? ClusterManager.Instance.activeWorld.worldInventory.GetAccessibleAmounts()
                : ClusterManager.Instance.GetAllWorldsAccessibleAmounts();
            var result = JObject.FromObject(new { tag, amount = 0, present = false });
            if (local) result["inventoryReady"] = InventoryReady;
            foreach (var entry in amounts)
            {
                if (entry.Key.Name != tag) continue;
                result["amount"] = entry.Value;
                result["present"] = true;
                break;
            }
            return result;
        }

        /// <summary>只读取世界库存追踪器的可访问储量，不扫描地图格子或地面物品。</summary>
        private static List<JObject> GetResources(int? worldId)
        {
            var result = new List<JObject>();
            var cluster = ClusterManager.Instance;
            if (cluster == null) return result;
            Dictionary<Tag, float> amounts;
            string scope;
            if (worldId.HasValue)
            {
                WorldContainer world = cluster.GetWorld(worldId.Value);
                amounts = world == null || world.worldInventory == null
                    ? new Dictionary<Tag, float>() : world.worldInventory.GetAccessibleAmounts();
                scope = "world:" + worldId.Value;
            }
            else
            {
                amounts = cluster.GetAllWorldsAccessibleAmounts();
                scope = "all_worlds";
            }
            foreach (KeyValuePair<Tag, float> pair in amounts)
            {
                if (pair.Key == null) continue;
                result.Add(new JObject { ["tag"] = pair.Key.Name, ["amountKg"] = pair.Value, ["scope"] = scope });
            }
            return result.OrderBy(item => (string)item["tag"], StringComparer.Ordinal).ToList();
        }

        /// <summary>读取当前研究和队列，使用研究系统已经维护的数据。</summary>
        private static List<JObject> GetResearch()
        {
            var result = new List<JObject>();
            Research research = Research.Instance;
            if (research == null) return result;
            TechInstance active = research.GetActiveResearch();
            if (active != null && active.tech != null)
                result.Add(ResearchItem(active, "active"));
            List<TechInstance> queue = research.GetResearchQueue();
            if (queue != null) foreach (TechInstance tech in queue)
                if (tech != null && tech.tech != null && (active?.tech == null || tech.tech.Id != active.tech.Id))
                    result.Add(ResearchItem(tech, "queued"));
            return result;
        }

        private static JObject ResearchItem(TechInstance instance, string status)
        {
            var item = new JObject { ["techId"] = instance.tech.Id, ["name"] = instance.tech.Name,
                ["status"] = status, ["progress"] = instance.GetTotalPercentageComplete() };
            JObject spent = ResearchSpent(instance, false);
            if (spent != null) item["spent"] = spent;
            return item;
        }

        /// <summary>只读取该科技的原生投入，保留已记录的零值，不补齐缺失或无效值。</summary>
        internal static JObject ResearchSpent(TechInstance instance, bool requireInvestment)
        {
            return ResearchPoints.Spent(instance?.tech?.costsByResearchTypeID,
                instance?.progressInventory?.PointsByTypeID, requireInvestment);
        }

        /// <summary>静态科技定义仅在未完成且已有投入时附带投入明细。</summary>
        internal static JObject Technology(Tech tech)
        {
            bool complete = tech.IsComplete();
            var item = JObject.FromObject(new { techId = tech.Id, name = tech.Name, complete,
                prerequisites = tech.requiredTech.Select(r => r.Id), unlocks = tech.unlockedItemIDs, costs = tech.costsByResearchTypeID });
            var research = Research.Instance;
            if (!complete && research != null)
            {
                JObject spent = ResearchSpent(research.GetTechInstance(tech.Id), true);
                if (spent != null) item["spent"] = spent;
            }
            return item;
        }

        /// <summary>读取房间探测器的缓存房间列表，不重新探测地图。</summary>
        private static List<JObject> GetRooms()
        {
            var result = new List<JObject>();
            Game game = Game.Instance;
            if (game == null || game.roomProber == null || game.roomProber.rooms == null) return result;
            foreach (Room room in game.roomProber.rooms)
            {
                if (room == null || room.cavity == null) continue;
                CavityInfo cavity = room.cavity;
                result.Add(new JObject { ["type"] = room.roomType == null ? "" : room.roomType.Name,
                    ["cellCount"] = cavity.NumCells, ["minX"] = cavity.minX, ["minY"] = cavity.minY,
                    ["maxX"] = cavity.maxX, ["maxY"] = cavity.maxY, ["buildingCount"] = cavity.buildings.Count,
                    ["plantCount"] = cavity.plants.Count, ["creatureCount"] = cavity.creatures.Count });
            }
            return result;
        }

        /// <summary>读取日程名称、警报开关和各时段允许的活动类型。</summary>
        private static List<JObject> GetSchedules()
        {
            var result = new List<JObject>();
            ScheduleManager manager = ScheduleManager.Instance;
            if (manager == null) return result;
            List<Schedule> schedules = manager.GetSchedules();
            if (schedules == null) return result;
            foreach (Schedule schedule in schedules)
            {
                if (schedule == null) continue;
                var blocks = new JArray();
                foreach (ScheduleBlock block in schedule.GetBlocks())
                    blocks.Add(new JObject { ["name"] = block.name, ["groupId"] = block.GroupId,
                        ["allowedTypes"] = new JArray(block.allowed_types.Select(type => type.ToString())) });
                result.Add(new JObject { ["name"] = schedule.name, ["alarmActivated"] = schedule.alarmActivated,
                    ["isDefaultForBionics"] = schedule.isDefaultForBionics, ["blocks"] = blocks });
            }
            return result;
        }

        /// <summary>读取当前活动世界警报状态。</summary>
        private static List<JObject> GetAlerts()
        {
            var result = new List<JObject>();
            ClusterManager cluster = ClusterManager.Instance;
            WorldContainer world = cluster == null ? null : cluster.activeWorld;
            if (world == null) return result;
            AlertStateManager.Instance alerts = world.AlertManager;
            if (alerts == null) return result;
            result.Add(new JObject { ["worldId"] = world.id, ["redAlert"] = alerts.IsRedAlertToggledOn(),
                ["yellowAlert"] = alerts.IsYellowAlert(), ["isOn"] = alerts.IsOn() });
            return result;
        }

        /// <summary>取得当前活动世界编号；无星图时返回空。</summary>
        private static int? GetActiveWorldId()
        {
            var cluster = ClusterManager.Instance;
            return cluster == null || cluster.activeWorld == null ? (int?)null : cluster.activeWorld.id;
        }

        /// <summary>为数据集合添加统一分页信息。</summary>
        private static JObject Page(string group, int offset, int limit, List<JObject> items)
        {
            var page = items.Skip(offset).Take(limit);
            return new JObject
            {
                ["group"] = group,
                ["total"] = items.Count,
                ["offset"] = offset,
                ["limit"] = limit,
                ["items"] = new JArray(page)
            };
        }
    }
}
