using System;
using System.Collections.Generic;
using System.Linq;
using Klei.AI;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>读取活动世界中选定有限房间的温度、明露生物与作物。</summary>
    internal static partial class Habitat
    {
        private const int DefaultLimit = 8;
        private const int MaximumLimit = 24;
        private const int WholeRoomCellLimit = 512;
        private const int LocalRadius = 8;

        private sealed class EntityRecord
        {
            internal int Cell;
            internal int InstanceId;
            internal int SessionObjectId;
            internal GameObject Critter;
            internal string Species;
            internal string Kind;
            internal JObject Json;
            internal bool? Wild;
            internal bool? Overcrowded;
            internal bool? Confined;
            internal bool? Trapped;
            internal bool? Bagged;
            internal bool? Flopping;
            internal bool? Drowning;
            internal bool? OutOfCalories;
            internal bool? FutureOvercrowded;
            internal float? BodyTemperature;
            internal bool? Uncomfortable;
            internal bool? TemperatureDeadly;
            internal bool? Hungry;
            internal bool? ReadyToBreed;
            internal bool? FullyGrownScales;
            internal bool? MealGrowthEffect;
            internal bool? MealFullyGrown;
            internal bool? BranchGrown;
            internal bool? FruitReady;
            internal bool? Happy;
            internal bool? Growing;
            internal bool? Grown;
            internal bool? Wilting;
            internal bool? WiltingWithRoot;
            internal bool? TemperatureNormal;
            internal OvercrowdingMonitor.Instance Crowd;
        }

        /// <summary>按指定格所属房间查询。实体和温度只覆盖可见、明露目标。</summary>
        public static JObject Read(JObject query)
        {
            if (query == null) throw new ArgumentNullException(nameof(query));
            string group = McpInput.Text(query, "group");
            if (group == "critter_diet") McpInput.Only(query, "group", "world", "x", "y", "critterId", "offset", "limit");
            else McpInput.Only(query, "group", "world", "x", "y", "offset", "limit");
            if (group != "habitat" && group != "room_heat" && group != "critter_diet")
                throw new ArgumentException("group 必须为 habitat、room_heat 或 critter_diet");
            int critterId = group == "critter_diet" ? McpInput.Int(query, "critterId", 1, int.MaxValue) : 0;
            int worldId = McpInput.Int(query, "world", 0, 254);
            int x = McpInput.Int(query, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(query, "y", 0, Grid.HeightInCells - 1);
            int offset = McpInput.Int(query, "offset", 0, int.MaxValue, 0);
            int limit = McpInput.Int(query, "limit", 1, MaximumLimit, DefaultLimit);

            ClusterManager cluster = ClusterManager.Instance;
            WorldContainer world = cluster == null ? null : cluster.GetWorld(worldId);
            if (world == null) throw new ArgumentException("未知世界编号: " + worldId);
            if (cluster.activeWorld != world) throw new InvalidOperationException(group + " 仅查询当前活动世界");

            int selectedCell = Grid.XYToCell(x, y);
            if (!Visible(selectedCell, worldId)) throw new ArgumentException("坐标必须位于活动世界的已揭示格");
            RoomProber prober = Game.Instance == null ? null : Game.Instance.roomProber;
            CavityInfo cavity = prober == null ? null : prober.GetCavityForCell(selectedCell);
            var result = new JObject
            {
                ["group"] = group, ["world"] = worldId, ["x"] = x, ["y"] = y,
                ["found"] = cavity != null, ["offset"] = offset, ["limit"] = limit,
                ["scope"] = "visibleRoom", ["hasMore"] = false
            };
            if (critterId != 0) result["critterId"] = critterId;
            if (cavity == null)
            {
                result["roomTypeId"] = JValue.CreateNull();
                result["area"] = 0;
                result["temperature"] = JValue.CreateNull();
                if (group == "room_heat") result["sides"] = new JArray();
                else if (group == "habitat") result["speciesCounts"] = new JArray();
                result["items"] = new JArray();
                result["total"] = 0;
                return result;
            }

            Room room = cavity.room;
            RoomType roomType = room == null ? null : room.roomType;
            result["roomTypeId"] = roomType == null ? JValue.CreateNull() : new JValue(roomType.Id);
            result["roomType"] = roomType == null ? "中性房间" : STRINGS.UI.StripLinkFormatting(roomType.Name);
            List<int> sampleCells = SelectSampleCells(cavity, prober, worldId, x, y);
            bool localSample = cavity.NumCells > WholeRoomCellLimit;
            result["area"] = sampleCells.Count;
            if (localSample)
            {
                int left = Math.Max(0, x - LocalRadius);
                int right = Math.Min(Grid.WidthInCells - 1, x + LocalRadius);
                int bottom = Math.Max(0, y - LocalRadius);
                int top = Math.Min(Grid.HeightInCells - 1, y + LocalRadius);
                result["sampleBounds"] = new JObject { ["minX"] = left, ["minY"] = bottom, ["maxX"] = right, ["maxY"] = top };
                result["sampleNote"] = "大洞穴只统计选点周围至多 17×17 格的可见同室部分。";
                result["scope"] = "localBounded";
            }
            result["temperature"] = HabitatMath.Temperature(
                sampleCells.Where(c => ValidTemperatureCell(c, worldId)), Grid.WidthInCells, c => Grid.Temperature[c]);

            if (group == "room_heat") return ReadHeat(result, cavity, prober, worldId, x, y, sampleCells, offset, limit);
            HashSet<int> sampledCellSet = new HashSet<int>(sampleCells);
            var eggs = new SortedDictionary<string, int>(StringComparer.Ordinal);
            List<EntityRecord> entities = ReadEntities(cavity, sampledCellSet, worldId, localSample, eggs);
            if (critterId != 0) return ReadDiet(result, entities, sampledCellSet, worldId, critterId, offset, limit);
            AddVisibleRegions(cavity, sampledCellSet, entities);
            AddRanchStation(result, selectedCell, sampledCellSet, entities);
            if (offset == 0 && !localSample)
            {
                AddExposure(result, selectedCell, worldId, sampledCellSet, entities);
                if (sampledCellSet.Count == cavity.NumCells) AddOxygenPool(result, sampledCellSet, entities);
            }
            result["groundEggInstances"] = JObject.FromObject(eggs);
            foreach (var item in entities) item.Json["sessionObjectId"] = item.SessionObjectId;
            entities.Sort(CompareEntity);
            result["speciesCounts"] = SpeciesSummary(entities, worldId);
            result["total"] = entities.Count;
            result["items"] = new JArray(entities.Skip(offset).Take(limit).Select(item => item.Json));
            long nextOffset = (long)offset + limit;
            result["hasMore"] = nextOffset < entities.Count;
            if (nextOffset < entities.Count) result["nextOffset"] = (int)nextOffset;
            result["note"] = "格温只计非固、非真空且有质量的格。occupiedTemperature 按当前不同站位格等权，bodyTemperature 按可读个体等权。鱼看池区 regionSize。蛋只计明露地面实例。";
            return result;
        }

        // 只读所选格上的牧场设备。不能调用会重新验证或改写候选队列的属性。
        private static void AddRanchStation(JObject result, int selectedCell, HashSet<int> cells, List<EntityRecord> entities)
        {
            GameObject station = Grid.Objects[selectedCell, (int)ObjectLayer.Building];
            if (station == null || station.GetComponent<BuildingComplete>() == null) return;
            RanchStation.Instance instance = station.GetSMI<RanchStation.Instance>();
            if (instance == null) return;
            int origin = Grid.PosToCell(station);
            if (!cells.Contains(origin)) return;
            var row = new JObject
            {
                ["prefab"] = station.GetComponent<KPrefabID>()?.PrefabTag.Name,
                ["x"] = Grid.CellToXY(origin).x, ["y"] = Grid.CellToXY(origin).y,
                ["hasRancher"] = instance.HasRancher,
                ["rancherReady"] = instance.IsRancherReady
            };
            var target = instance.ActiveRanchable?.master?.GetComponent<KPrefabID>();
            int? obj = target == null ? (int?)null : target.gameObject.GetInstanceID();
            // 只关联本次可见、明露的同室动物。目标可以在另一页。
            if (obj.HasValue && entities.Any(e => e.Kind == "critter" && e.SessionObjectId == obj.Value))
                row["targetSessionObjectId"] = obj.Value;
            var shearMeter = ShearMeter.Read(station);
            if (shearMeter != null) row["shearMeter"] = shearMeter;
            result["ranchStation"] = row;
        }

        private static List<int> SelectSampleCells(CavityInfo cavity, RoomProber prober, int worldId, int x, int y)
        {
            var cells = new List<int>();
            if (cavity.NumCells <= WholeRoomCellLimit)
            {
                if (cavity.cells != null) foreach (int cell in cavity.cells)
                    if (Visible(cell, worldId)) cells.Add(cell);
            }
            else
            {
                int left = Math.Max(0, x - LocalRadius);
                int right = Math.Min(Grid.WidthInCells - 1, x + LocalRadius);
                int bottom = Math.Max(0, y - LocalRadius);
                int top = Math.Min(Grid.HeightInCells - 1, y + LocalRadius);
                for (int py = bottom; py <= top; py++)
                    for (int px = left; px <= right; px++)
                    {
                        int cell = Grid.XYToCell(px, py);
                        if (Visible(cell, worldId) && prober.GetCavityForCell(cell) == cavity)
                            cells.Add(cell);
                    }
            }
            cells.Sort();
            return cells;
        }

        private static bool Visible(int cell, int worldId)
        {
            return Grid.IsWorldValidCell(cell) && Grid.WorldIdx[cell] == worldId && Grid.IsVisible(cell);
        }

        private static bool ValidTemperatureCell(int cell, int worldId)
        {
            if (!Visible(cell, worldId) || Grid.Solid[cell] || Grid.Mass[cell] <= 0f) return false;
            return Grid.Element[cell].id != SimHashes.Vacuum;
        }

        private static List<EntityRecord> ReadEntities(CavityInfo cavity, HashSet<int> sampledCells, int worldId,
            bool localSample, SortedDictionary<string, int> eggs)
        {
            var result = new List<EntityRecord>();
            // 旧存档中曾见两个活体共用 KPrefabID.InstanceID。只按当前 Unity 对象消除重复索引。
            var seen = new HashSet<int>();
            var rails = new RailSnapshot();
            // 同格可能有多条鱼与蛋。沿格内拾取物链读取，不用房间面积估计水生动物数量。
            foreach (int cell in sampledCells)
            {
                AddCritter(Grid.Objects[cell, (int)ObjectLayer.Critter], cell, sampledCells, worldId, result, seen);
                AddPlant(Grid.Objects[cell, (int)ObjectLayer.Plants], cell, sampledCells, worldId, result, seen);
                // 菌斑根等一次性采集物占 Building 层。只认明露的原生植株，不能读实心格里的埋藏物。
                var building = Grid.Objects[cell, (int)ObjectLayer.Building];
                if (!Grid.Solid[cell] && building != null && building.GetComponent<BasicForagePlantPlanted>() != null)
                    AddPlant(building, cell, sampledCells, worldId, result, seen);
                var first = Grid.Objects[cell, (int)ObjectLayer.Pickupables];
                if (first == null) continue;
                for (var node = first.GetComponent<Pickupable>()?.objectLayerListItem; node != null; node = node.nextItem)
                {
                    var go = node.gameObject;
                    if (go == null) continue;
                    if (!go.HasTag(GameTags.Egg))
                    {
                        if (go.GetComponent<Brain>() != null)
                            AddCritter(go, cell, sampledCells, worldId, result, seen);
                        continue;
                    }
                    var item = go.GetComponent<Pickupable>();
                    if (item == null || item.storage != null || !BuriedMarkers.IsExposed(item, cell) ||
                        rails.CellOf(item).HasValue) continue;
                    string name = go.PrefabID().Name;
                    eggs.TryGetValue(name, out int count);
                    eggs[name] = count + 1;
                }
            }
            // 同格叠放的动物未必都在拾取物链。只查当前腔室的登记表，并按采样格筛选。
            AddCritters(cavity.creatures, sampledCells, worldId, result, seen);
            AddCritters(cavity.fishes, sampledCells, worldId, result, seen);
            foreach (var hive in Components.BeeHives)
            {
                var prefab = hive?.GetComponent<KPrefabID>();
                if (prefab != null && !prefab.HasTag(GameTags.Entombed))
                    AddCritter(prefab.gameObject, -1, sampledCells, worldId, result, seen);
            }
            // 野生作物可能既不在 Plants 占位层，也不在 cavity.plants。按可见格的连续行
            // 查游戏的植物空间索引，再按锚点、世界和实例去重，避免扫描整张地图。
            AddIndexedPlants(sampledCells, worldId, result, seen);
            if (!localSample)
            {
                if (cavity.plants != null)
                    foreach (KPrefabID prefab in cavity.plants)
                        AddPlant(prefab == null ? null : prefab.gameObject, -1, sampledCells, worldId, result, seen);
            }
            return result;
        }

        // RegionSize 是原生整池或整间面积。只有用采样内已揭示格核足才返回该值。
        private static void AddVisibleRegions(CavityInfo cavity, HashSet<int> cells, List<EntityRecord> entities)
        {
            var ponds = new Dictionary<FishOvercrowingManager.Pond, int>();
            var manager = FishOvercrowingManager.Instance;
            if (manager != null && entities.Any(e => e.Crowd != null && e.Crowd.pond != null))
            {
                foreach (int cell in cells)
                {
                    var pond = manager.GetPond(cell);
                    if (pond == null) continue;
                    ponds.TryGetValue(pond, out int count);
                    ponds[pond] = count + 1;
                }
            }
            foreach (var item in entities)
            {
                var crowd = item.Crowd;
                if (crowd == null) continue;
                int visible = 0;
                if (crowd.IsFish)
                {
                    if (crowd.pond != null) ponds.TryGetValue(crowd.pond, out visible);
                }
                else if (crowd.cavity == cavity) visible = cells.Count;
                HabitatMath.AddRegion(item.Json, visible, crowd.RegionSize, crowd.IsFish && !crowd.IsInPond);
            }
        }

        private static void AddIndexedPlants(HashSet<int> sampledCells, int worldId,
            List<EntityRecord> result, HashSet<int> seen)
        {
            GameScenePartitioner partitioner = GameScenePartitioner.Instance;
            if (partitioner == null || partitioner.plants == null) return;
            var entries = new List<ScenePartitionerEntry>();
            int width = Grid.WidthInCells;
            foreach (int first in sampledCells)
            {
                int x = first % width;
                if (x > 0 && sampledCells.Contains(first - 1)) continue;
                int length = 1;
                while (x + length < width && sampledCells.Contains(first + length)) length++;
                entries.Clear();
                partitioner.GatherEntries(x, first / width, length, 1, partitioner.plants, entries);
                foreach (ScenePartitionerEntry entry in entries)
                {
                    var prefab = entry.obj as KPrefabID;
                    if (prefab == null || seen.Contains(prefab.gameObject.GetInstanceID())) continue;
                    AddPlant(prefab.gameObject, -1, sampledCells, worldId, result, seen);
                }
            }
        }

        private static void AddCritters(List<KPrefabID> candidates, HashSet<int> sampledCells, int worldId,
            List<EntityRecord> result, HashSet<int> seen)
        {
            if (candidates == null) return;
            foreach (KPrefabID prefab in candidates)
                AddCritter(prefab == null ? null : prefab.gameObject, -1, sampledCells, worldId, result, seen);
        }

        private static void AddCritter(GameObject go, int knownCell, HashSet<int> sampledCells, int worldId,
            List<EntityRecord> result, HashSet<int> seen)
        {
            if (!ExposedAt(go, knownCell, sampledCells, worldId) || go.GetComponent<Brain>() == null ||
                go.GetComponent<MinionIdentity>() != null || go.HasTag(GameTags.Dead) || go.HasTag(GameTags.Robot)) return;
            Pickupable pickup = go.GetComponent<Pickupable>();
            if (pickup != null && (pickup.IsEntombed || pickup.storage != null || !BuriedMarkers.IsExposed(pickup, pickup.cachedCell))) return;
            if (!seen.Add(go.GetInstanceID())) return;
            result.Add(CritterRecord(go, worldId));
        }

        private static void AddPlant(GameObject go, int knownCell, HashSet<int> sampledCells, int worldId,
            List<EntityRecord> result, HashSet<int> seen)
        {
            if (!ExposedAt(go, knownCell, sampledCells, worldId) || go.HasTag(GameTags.Entombed)) return;
            if (go.GetComponent<BasicForagePlantPlanted>() != null)
            {
                if (Grid.Solid[Grid.PosToCell(go)] || go.GetComponent<Harvestable>() == null) return;
            }
            else if (go.GetComponent<Growing>() == null && go.GetComponent<TemperatureVulnerable>() == null && go.GetComponent<WiltCondition>() == null) return;
            if (!seen.Add(go.GetInstanceID())) return;
            result.Add(PlantRecord(go, worldId, sampledCells));
        }

        private static bool ExposedAt(GameObject go, int knownCell, HashSet<int> sampledCells, int worldId)
        {
            if (go == null || !go.activeInHierarchy) return false;
            int cell = knownCell >= 0 ? knownCell : Grid.PosToCell(go);
            if (Grid.PosToCell(go) != cell) return false;
            return sampledCells.Contains(cell) && Visible(cell, worldId);
        }

        private static readonly string[] CareEffectIds =
        {
            "Ranched", "AteFromFeeder", "InteractedWithCritterCondo", "OutOfCaloriesTame", "Fertile"
        };

        /// <summary>按编号查询的明露自由动物也可核对占地，适用于大型洞穴和没有房间的环境。</summary>
        internal static void AddSelectedCritterTemperature(GameObject go, int cell, JObject row)
        {
            var cluster = ClusterManager.Instance;
            if (cluster == null || !Grid.IsValidCell(cell) || !Visible(cell, cluster.activeWorldId)) return;
            int world = cluster.activeWorldId;
            row["sessionObjectId"] = go.GetInstanceID();
            row["cellTemperatureK"] = ValidTemperatureCell(cell, world) ? new JValue(Grid.Temperature[cell]) : JValue.CreateNull();
            var record = new EntityRecord { Cell = cell, Json = row };
            AddLifeStage(go, record);
            AddCritterTemperature(go, world, record, go.GetComponent<Effects>());
            AddBeeInfo(go, row);
        }

        /// <summary>目标个体和房内清单共用同一口径。未挂溺水监视器不能推断能否水下生存。</summary>
        private static void AddLifeStage(GameObject go, EntityRecord record)
        {
            var age = go.GetComponent<Modifiers>()?.amounts?.Get("Age");
            if (age != null)
            {
                if (HabitatMath.Finite(age.value)) record.Json["ageCycles"] = age.value;
                if (age.maxAttribute != null)
                {
                    float max = age.GetMax();
                    if (HabitatMath.Finite(max)) record.Json["ageMaximumCycles"] = max;
                }
            }
            record.Json["hasBabyMonitor"] = go.GetSMI<BabyMonitor.Instance>() != null;
            var monitor = go.GetComponent<DrowningMonitor>();
            if (monitor == null) return;
            record.Drowning = monitor.Drowning;
            record.Json["drowning"] = record.Drowning.Value;
            record.Json["canDrownToDeath"] = monitor.canDrownToDeath;
        }

        /// <summary>个体和整间牧场的温度使用相同的原生占地和可见性规则。</summary>
        private static void AddCritterTemperature(GameObject go, int worldId, EntityRecord record, Effects effects)
        {
            int cell = record.Cell;
            var row = record.Json;
            CritterTemperatureMonitor.Instance temperature = go.GetSMI<CritterTemperatureMonitor.Instance>();
            if (temperature != null)
            {
                record.BodyTemperature = temperature.GetTemperatureInternal();
                row["internalTemperatureK"] = record.BodyTemperature.Value;
                // 占地不一定以角色动画的脚位为原点。按原生监视器的缓存格和偏移表取值。
                int origin = temperature.pickupable == null ? -1 : temperature.pickupable.cachedCell;
                var offsets = temperature.occupyArea == null ? null : temperature.occupyArea.OccupiedCellsOffsets;
                int[] occupied = !Grid.IsValidCell(origin) || !Visible(origin, worldId) ? Array.Empty<int>() :
                    offsets == null ? new[] { origin } : offsets.Select(o => Grid.OffsetCell(origin, o)).ToArray();
                var facing = temperature.occupyArea == null ? null : temperature.occupyArea.GetComponent<Facing>();
                var contact = HabitatMath.TemperatureContact(occupied, Grid.WidthInCells, record.BodyTemperature.Value,
                    c => Grid.IsValidCell(c) && Visible(c, worldId), c => Grid.Element[c].id.ToString(), c => Grid.Temperature[c], c => Grid.Solid[c],
                    origin, facing == null ? (bool?)null : facing.facingLeft,
                    temperature.occupyArea == null ? (bool?)null : temperature.occupyArea.updateWithFacing);
                bool partial = (bool)contact["partial"];
                row["inVacuum"] = partial ? JValue.CreateNull() : new JValue(temperature.IsEntirelyInVaccum());
                row["externalTemperatureK"] = partial ? JValue.CreateNull() : new JValue(temperature.GetTemperatureExternal());
                if (partial || occupied.Length != 1 || origin != cell || occupied[0] != cell ||
                    (int)contact["solid"] != 0 || (int)contact["bodySubstitute"] != 0)
                    row["temperatureContact"] = contact;
                if (temperature.health != null)
                {
                    row["hitPoints"] = temperature.health.hitPoints;
                    row["maxHitPoints"] = temperature.health.maxHitPoints;
                }

                if (effects != null)
                {
                    record.Uncomfortable = effects.HasEffect("EffectCritterTemperatureUncomfortable");
                    row["temperatureUncomfortable"] = record.Uncomfortable.Value;
                    record.TemperatureDeadly = effects.HasEffect("EffectCritterTemperatureDeadly");
                    row["temperatureDeadly"] = record.TemperatureDeadly.Value;
                }
                row["temperatureLimitsK"] = new JObject
                {
                    ["deadlyLow"] = temperature.def.temperatureColdDeadly,
                    ["uncomfortableLow"] = temperature.def.temperatureColdUncomfortable,
                    ["uncomfortableHigh"] = temperature.def.temperatureHotUncomfortable,
                    ["deadlyHigh"] = temperature.def.temperatureHotDeadly
                };
            }
        }

        // 停用由原生标签决定，脚下实格另按当前监视偏移读取。不能从缺一格反推停用原因。
        private static void AddHiveSupport(GameObject go, JObject info)
        {
            var monitor = go.GetComponent<FoundationMonitor>();
            var cluster = ClusterManager.Instance;
            int origin = Grid.PosToCell(go);
            if (monitor?.monitorCells == null || monitor.monitorCells.Length == 0 || cluster == null ||
                !Grid.IsValidCell(origin) || !Visible(origin, cluster.activeWorldId)) return;
            var cells = new JArray();
            foreach (var offset in monitor.monitorCells)
            {
                if (!Grid.IsCellOffsetValid(origin, offset)) continue;
                int c = Grid.OffsetCell(origin, offset);
                if (!Visible(c, cluster.activeWorldId)) continue;
                cells.Add(new JObject
                {
                    ["x"] = c % Grid.WidthInCells, ["y"] = c / Grid.WidthInCells,
                    ["solid"] = Grid.Solid[c], ["element"] = Grid.Element[c].id.ToString()
                });
            }
            var support = new JObject
            {
                ["required"] = monitor.needsFoundation,
                ["missingTag"] = go.HasTag(GameTags.Creatures.HasNoFoundation),
                ["partial"] = cells.Count != monitor.monitorCells.Length, ["cells"] = cells
            };
            if (cells.Count == monitor.monitorCells.Length)
                support["suitableAtAnchor"] = monitor.IsSuitableFoundation(origin);
            info["foundation"] = support;
        }

        // 辐射蜂巢是有 Brain 的固定生物，既没有拾取物，也未必登记在腔室动物表。
        // 原生禁用条件只含无支撑、掩埋和溺水，温度与食物需分开判断。
        private static void AddBeeInfo(GameObject go, JObject row)
        {
            var exposure = go.GetSMI<BeeSleepMonitor.Instance>();
            if (exposure != null)
            {
                var driver = go.GetComponent<ChoreDriver>();
                var sleep = (driver?.GetCurrentChore() as Chore<BeeSleepStates.Instance>)?.smi;
                var consumer = go.GetComponent<ElementConsumer>();
                var bee = new JObject { ["co2Exposure"] = exposure.CO2Exposure };
                // 找落点和飞过去也在执行睡眠任务，只有 loop 确认处于持续睡眠阶段。
                if (driver != null)
                    bee["sleepPhase"] = sleep == null ? "none" : sleep.IsInsideState(sleep.sm.sleep.loop) ? "loop" :
                        sleep.IsInsideState(sleep.sm.sleep.pre) ? "enter" :
                        sleep.IsInsideState(sleep.sm.sleep.pst) ? "exit" : "other";
                if (consumer != null && consumer.elementToConsume == SimHashes.CarbonDioxide)
                    bee["sleepConsumptionKgPerSecond"] = consumer.consumptionRate;
                row["bee"] = bee;
            }
            var hive = go.GetSMI<BeeHive.StatesInstance>();
            if (hive == null || go.HasTag(GameTags.Entombed)) return;
            var info = new JObject { ["fullyGrown"] = hive.IsFullyGrown(), ["disabled"] = hive.IsDisabled() };
            AddHiveSupport(go, info);
            var limits = hive.GetComponent<TemperatureVulnerable>();
            if (limits != null)
            {
                info["internalTemperatureK"] = limits.InternalTemperature;
                info["temperatureState"] = limits.GetInternalTemperatureState.ToString();
                info["lethal"] = limits.IsLethal;
                info["lethalLowK"] = limits.TemperatureLethalLow;
                info["warningLowK"] = limits.TemperatureWarningLow;
                info["warningHighK"] = limits.TemperatureWarningHigh;
                info["lethalHighK"] = limits.TemperatureLethalHigh;
            }
            var amount = hive.GetComponent<Modifiers>()?.amounts?.Get("Calories");
            if (amount != null)
            {
                info["kcal"] = amount.value / 1000f;
                if (amount.deltaAttribute != null)
                {
                    float rate = amount.GetDelta();
                    if (HabitatMath.Finite(rate)) info["rawDeltaKcalPerSecond"] = rate / 1000f;
                }
            }
            var stomach = go.GetSMI<BeehiveCalorieMonitor.Instance>();
            if (stomach != null) info["hungry"] = stomach.IsHungry();
            var storage = go.GetComponent<Storage>();
            if (storage != null)
            {
                info["uraniumOreKg"] = storage.GetMassAvailable(BeeHiveTuning.CONSUMED_ORE);
                info["enrichedUraniumKg"] = storage.GetMassAvailable(BeeHiveTuning.PRODUCED_ORE);
            }
            var harvest = go.GetSMI<HiveHarvestMonitor.Instance>();
            if (harvest?.def != null) info["harvestThresholdKg"] = harvest.def.harvestThreshold;
            row["hive"] = info;
        }

        private static EntityRecord CritterRecord(GameObject go, int worldId)
        {
            int cell = Grid.PosToCell(go);
            KPrefabID prefab = go.GetComponent<KPrefabID>();
            string species = prefab == null ? go.name : prefab.PrefabTag.Name;
            var row = new JObject { ["kind"] = "critter", ["id"] = prefab == null ? -1 : prefab.InstanceID,
                ["speciesId"] = species, ["name"] = STRINGS.UI.StripLinkFormatting(go.GetProperName()), ["cell"] = cell,
                ["x"] = Grid.CellToXY(cell).x, ["y"] = Grid.CellToXY(cell).y, ["world"] = worldId,
                ["cellTemperatureK"] = ValidTemperatureCell(cell, worldId) ? new JValue(Grid.Temperature[cell]) : JValue.CreateNull() };
            var record = new EntityRecord { Cell = cell, SessionObjectId = go.GetInstanceID(), InstanceId = prefab == null ? int.MaxValue : prefab.InstanceID,
                Species = species, Kind = "critter", Critter = go, Json = row };

            var modifiers = go.GetComponent<Modifiers>();
            AddLifeStage(go, record);
            var effects = go.GetComponent<Effects>();
            if (effects != null)
            {
                var care = new JArray();
                foreach (var id in CareEffectIds)
                    if (effects.HasEffect(id)) care.Add(id);
                row["careEffects"] = care;
            }
            AddCritterTemperature(go, worldId, record, effects);
            AddSurfaceAir(go, effects, cell, worldId, row);
            AddBeeInfo(go, row);

            OvercrowdingMonitor.Instance crowd = go.GetSMI<OvercrowdingMonitor.Instance>();
            if (crowd != null)
            {
                record.Crowd = crowd;
                row["usesPondSize"] = crowd.IsFish;
                row["isInPond"] = crowd.IsInPond;
                if (crowd.IsFish) FishWater.DescribeFish(row, cell, worldId);
                bool crowded = crowd.regionAnalysis.IsOvercrowded;
                bool confined = crowd.regionAnalysis.IsConfined;
                bool futureCrowded = crowd.regionAnalysis.IsFutureOvercrowded;
                row["overcrowded"] = crowded;
                row["confined"] = confined;
                row["futureOvercrowded"] = futureCrowded;
                var activeEffects = new JArray();
                if (crowd.overcrowded.instance != null) activeEffects.Add("overcrowded");
                if (crowd.confined.instance != null) activeEffects.Add("confined");
                if (crowd.futureOvercrowded.instance != null) activeEffects.Add("futureOvercrowded");
                row["overcrowdingEffects"] = activeEffects;
                record.Overcrowded = crowded;
                record.Confined = confined;
                record.FutureOvercrowded = futureCrowded;
            }

            bool trapped = prefab != null && prefab.HasTag(GameTags.Trapped);
            row["trapped"] = trapped;
            record.Trapped = trapped;
            if (prefab != null)
            {
                record.Bagged = prefab.HasTag(GameTags.Creatures.Bagged);
                row["bagged"] = record.Bagged.Value;
                if (prefab.HasTag(GameTags.Creatures.Deliverable)) row["deliverable"] = true;
                // The Flopping tag can also be present on fish swimming normally.
                // Only a running flop chore demonstrates that behaviour.
                if ((crowd != null && crowd.IsFish) || go.GetSMI<FlopMonitor.Instance>() != null)
                {
                    ChoreDriver driver = go.GetComponent<ChoreDriver>();
                    if (driver != null)
                    {
                        var current = driver.GetCurrentChore();
                        record.Flopping = current is Chore<FlopStates.Instance>;
                        row["beingCaptured"] = current is Chore<FixedCaptureStates.Instance>;
                        var bag = (current as Chore<BaggedStates.Instance>)?.smi;
                        if (record.Bagged == true && bag?.def != null && GameClock.Instance != null)
                        {
                            var timing = BagTiming.Describe(GameClock.Instance.GetTime(), bag.baggedTime,
                                bag.def.escapeTime, prefab.HasTag(GameTags.Stored));
                            if (timing != null) row["bagTiming"] = timing;
                        }
                        row["flopping"] = record.Flopping.Value;
                    }
                }
            }

            WildnessMonitor.Instance wildness = go.GetSMI<WildnessMonitor.Instance>();
            if (wildness != null)
            {
                row["wildness"] = wildness.wildness == null ? JValue.CreateNull() : new JValue(wildness.wildness.value);
                row["isWild"] = wildness.IsWild();
                record.Wild = wildness.IsWild();
            }

            HappinessMonitor.Instance happiness = go.GetSMI<HappinessMonitor.Instance>();
            if (happiness != null && happiness.happiness != null)
            {
                float value = happiness.happiness.GetTotalValue();
                row["happiness"] = value;
                row["happinessBand"] = HabitatMath.HappinessBand(value, happiness.def.happyThreshold,
                    happiness.def.glumThreshold, happiness.def.miserableThreshold);
                record.Happy = value >= happiness.def.happyThreshold;
            }

            FertilityMonitor.Instance fertility = go.GetSMI<FertilityMonitor.Instance>();
            if (fertility != null)
            {
                row["fertility"] = fertility.fertility == null ? JValue.CreateNull() : new JValue(fertility.fertility.value);
                if (fertility.fertility?.deltaAttribute != null)
                {
                    float rate = fertility.fertility.GetDelta();
                    if (HabitatMath.Finite(rate)) row["rawFertilityDeltaPerSecond"] = rate;
                }
                if (fertility.fertility?.maxAttribute != null)
                {
                    float maximum = fertility.fertility.GetMax();
                    if (HabitatMath.Finite(maximum)) row["fertilityMaximum"] = maximum;
                }
                row["readyToBreed"] = fertility.IsReadyToLayEgg();
                var chances = new JArray();
                if (fertility.breedingChances != null)
                    foreach (FertilityMonitor.BreedingChance chance in fertility.breedingChances.OrderBy(item => item.egg.Name, StringComparer.Ordinal))
                        chances.Add(new JObject { ["eggId"] = chance.egg.Name, ["weight"] = chance.weight });
                row["breedingChances"] = chances;
                record.ReadyToBreed = fertility.IsReadyToLayEgg();
            }

            // 依进食长毛或长角的动物有独立的状态与计时，不能从气氛、饥饿或装饰动画推断。
            var shear = go.GetSMI<WellFedShearable.Instance>();
            if (shear?.scaleGrowth != null && shear.def != null && effects != null &&
                !string.IsNullOrWhiteSpace(shear.def.effectId))
            {
                var diet = shear.def;
                var effect = effects.Get(diet.effectId);
                var growth = ShearGrowth.FromMeal(shear.scaleGrowth.value, shear.scaleGrowth.GetMax(),
                    shear.scaleGrowth.GetDelta(), shear.IsFullyGrown(), diet.effectId, effect != null,
                    effect?.timeRemaining, diet.requiredDiet.Name, diet.caloriesPerCycle, diet.growthDurationCycles,
                    diet.itemDroppedOnShear.Name, diet.dropMass);
                if (growth != null)
                {
                    row["mealGrowth"] = growth;
                    record.MealGrowthEffect = effect != null;
                    record.MealFullyGrown = (bool)growth["fullyGrown"];
                }
            }

            ScaleGrowthMonitor.Instance scales = go.GetSMI<ScaleGrowthMonitor.Instance>();
            if (scales != null && scales.def != null && scales.scaleGrowth != null)
            {
                record.FullyGrownScales = scales.IsFullyGrown();
                row["scaleGrowth"] = new JObject
                {
                    ["value"] = scales.scaleGrowth.value,
                    ["maximum"] = scales.scaleGrowth.GetMax(),
                    ["rawDeltaPerSecond"] = scales.scaleGrowth.GetDelta(),
                    ["cellElement"] = Grid.Element[cell].id.ToString(),
                    ["fullyGrown"] = record.FullyGrownScales.Value,
                    ["targetAtmosphere"] = scales.def.targetAtmosphere.ToString(),
                    ["drop"] = scales.def.itemDroppedOnShear.Name,
                    ["dropMassKg"] = scales.def.dropMass
                };
            }

            CreatureCalorieMonitor.Instance calories = go.GetSMI<CreatureCalorieMonitor.Instance>();
            if (calories?.calories?.maxAttribute != null)
            {
                var amount = calories.calories;
                float capacity = amount.GetMax();
                if (!HabitatMath.Finite(capacity) || capacity <= 0 || !HabitatMath.Finite(amount.value))
                    return record;
                HabitatMath.AddFoodEnergy(row, amount.value, capacity,
                    amount.deltaAttribute == null ? (float?)null : amount.GetDelta(),
                    modifiers?.attributes?.Get("Metabolism")?.GetTotalValue());
                bool hungry = calories.IsHungry();
                row["hungry"] = hungry;
                record.OutOfCalories = calories.IsOutOfCalories();
                row["outOfCalories"] = record.OutOfCalories.Value;
                row["hungryRatio"] = calories.HungryRatio;
                row["caloriesFraction"] = calories.GetCalories0to1();
                record.Hungry = hungry;
            }
            return record;
        }

        private static EntityRecord PlantRecord(GameObject go, int worldId, HashSet<int> sampledCells)
        {
            int cell = Grid.PosToCell(go);
            KPrefabID prefab = go.GetComponent<KPrefabID>();
            string species = prefab == null ? go.name : prefab.PrefabTag.Name;
            MutantPlant mutant = go.GetComponent<MutantPlant>();
            var row = new JObject { ["kind"] = "plant", ["id"] = prefab == null ? -1 : prefab.InstanceID,
                ["speciesId"] = species, ["name"] = mutant != null && !mutant.IsIdentified ? species : STRINGS.UI.StripLinkFormatting(go.GetProperName()), ["cell"] = cell,
                ["x"] = Grid.CellToXY(cell).x, ["y"] = Grid.CellToXY(cell).y, ["world"] = worldId,
                ["cellTemperatureK"] = ValidTemperatureCell(cell, worldId) ? new JValue(Grid.Temperature[cell]) : JValue.CreateNull() };
            var record = new EntityRecord { Cell = cell, SessionObjectId = go.GetInstanceID(), InstanceId = prefab == null ? int.MaxValue : prefab.InstanceID,
                Species = species, Kind = "plant", Json = row };

            var harvest = go.GetComponent<Harvestable>();
            if (harvest != null) row["canBeHarvested"] = harvest.CanBeHarvested;
            if (go.GetComponent<BasicForagePlantPlanted>() != null) row["singleHarvest"] = true;
            if (species == OxyCoralConfig.ID) AddFlueCoral(go, worldId, row);
            if (species == SpaceTreeConfig.ID || species == SpaceTreeBranchConfig.ID) AddNectarTree(go, cell, worldId, row);
            Growing growing = go.GetComponent<Growing>();
            if (growing != null)
            {
                row["isGrowing"] = growing.IsGrowing();
                row["isGrown"] = growing.IsGrown();
                row["growthFraction"] = growing.PercentGrown();
                row["isWildPlanted"] = growing.IsWildPlanted();
                record.Growing = growing.IsGrowing();
                record.Grown = growing.IsGrown();
            }

            // 漫殖藤和塔藻的枝段长成后，还要单独等待果实或藻蝌蚪成熟。
            void Branch(string key, int number, bool grown, float progress, bool ready, float fruit, bool wild)
            {
                record.BranchGrown = grown;
                record.FruitReady = ready;
                row[key] = new JObject
                {
                    ["branchNumber"] = number,
                    ["branchGrown"] = grown,
                    ["branchFraction"] = HabitatMath.Finite(progress) ? new JValue(progress) : JValue.CreateNull(),
                    ["fruitReady"] = ready,
                    ["fruitFraction"] = HabitatMath.Finite(fruit) ? new JValue(fruit) : JValue.CreateNull(),
                    ["isWildPlanted"] = wild
                };
            }
            // 原生枝条判定还会检查母株或根株，局部取样只关联同范围内的明露活株。
            void RootStatus(string key, GameObject root, Func<bool> wiltingWithRoot)
            {
                if (!ExposedAt(root, -1, sampledCells, worldId) || root.HasTag(GameTags.Entombed)) return;
                var rootWilt = root.GetComponent<WiltCondition>();
                if (rootWilt == null || go.GetComponent<WiltCondition>() == null) return;
                var id = root.GetComponent<KPrefabID>();
                int origin = Grid.PosToCell(root);
                Grid.CellToXY(origin, out int x, out int y);
                bool wilting = wiltingWithRoot();
                record.WiltingWithRoot = wilting;
                row[key]["wiltingWithRoot"] = wilting;
                row[key]["root"] = new JObject {
                    ["id"] = id == null ? (int?)null : id.InstanceID,
                    ["cell"] = origin, ["x"] = x, ["y"] = y, ["wilting"] = rootWilt.IsWilting()
                };
            }
            if (go.GetSMI<VineBranch.Instance>() is VineBranch.Instance vine)
            {
                Branch("vine", vine.MyBranchNumber, vine.IsGrown, vine.GrowthPercentage,
                    vine.IsReadyForHarvest, vine.FruitGrowthPercentage, vine.IsWild);
                RootStatus("vine", vine.Mother, () => vine.IsWilting);
            }
            else if (go.GetSMI<SeaTreeBranch.Instance>() is SeaTreeBranch.Instance kelp)
            {
                Branch("towerKelp", kelp.MyBranchNumber, kelp.IsGrown, kelp.GrowthPercentage,
                    kelp.IsReadyForHarvest, kelp.FruitGrowthPercentage, kelp.IsWild);
                RootStatus("towerKelp", kelp.Root, () => kelp.IsWilting);
            }

            TemperatureVulnerable temperature = go.GetComponent<TemperatureVulnerable>();
            if (temperature != null)
            {
                float cellTemperature = Grid.Temperature[cell];
                float internalTemperature = temperature.InternalTemperature;
                record.BodyTemperature = internalTemperature;
                row["temperature"] = new JObject
                {
                    ["warningLowK"] = temperature.TemperatureWarningLow,
                    ["warningHighK"] = temperature.TemperatureWarningHigh,
                    ["internalK"] = internalTemperature,
                    ["isNormal"] = temperature.IsNormal
                };
                if (ValidTemperatureCell(cell, worldId))
                    row["temperature"]["internalMinusCellK"] = internalTemperature - cellTemperature;
                record.TemperatureNormal = temperature.IsNormal;
            }

            WiltCondition wilt = go.GetComponent<WiltCondition>();
            if (wilt != null)
            {
                var reasons = new List<WiltCondition.Condition>();
                wilt.CurrentWiltSources(reasons);
                bool wilting = wilt.IsWilting();
                row["wilting"] = wilting;
                row["wiltReasons"] = new JArray(reasons.Select(reason => reason.ToString()));
                if (wilting) row["wiltCausesText"] = wilt.WiltCausesString();
                record.Wilting = wilting;
            }
            return record;
        }

        private static int CompareEntity(EntityRecord left, EntityRecord right)
        {
            int compare = left.Cell.CompareTo(right.Cell);
            if (compare != 0) return compare;
            compare = string.Compare(left.Kind, right.Kind, StringComparison.Ordinal);
            if (compare != 0) return compare;
            compare = string.Compare(left.Species, right.Species, StringComparison.Ordinal);
            if (compare != 0) return compare;
            compare = left.InstanceId.CompareTo(right.InstanceId);
            return compare != 0 ? compare : left.SessionObjectId.CompareTo(right.SessionObjectId);
        }

        private static JArray SpeciesSummary(List<EntityRecord> entities, int worldId)
        {
            var rows = new JArray();
            foreach (var group in entities.GroupBy(item => item.Kind + "\0" + item.Species)
                .OrderBy(group => group.First().Kind, StringComparer.Ordinal)
                .ThenBy(group => group.First().Species, StringComparer.Ordinal))
            {
                EntityRecord[] items = group.ToArray();
                var row = new JObject { ["kind"] = items[0].Kind, ["speciesId"] = items[0].Species, ["count"] = items.Length };
                HabitatMath.AddTemperatures(row, items.Select(i => i.Cell), Grid.WidthInCells,
                    c => ValidTemperatureCell(c, worldId) ? Grid.Temperature[c] : float.NaN,
                    items.Select(i => i.BodyTemperature));
                AddCount(row, "wild", items, item => item.Wild);
                int knownWild = items.Count(item => item.Wild.HasValue);
                if (knownWild > 0) row["tameCount"] = knownWild - items.Count(item => item.Wild == true);
                AddCount(row, "overcrowded", items, item => item.Overcrowded);
                AddCount(row, "confined", items, item => item.Confined);
                AddCount(row, "trapped", items, item => item.Trapped);
                AddCount(row, "bagged", items, item => item.Bagged);
                AddCount(row, "flopping", items, item => item.Flopping);
                AddCount(row, "drowning", items, item => item.Drowning);
                AddCount(row, "outOfCalories", items, item => item.OutOfCalories);
                AddCount(row, "futureOvercrowded", items, item => item.FutureOvercrowded);
                AddCount(row, "temperatureUncomfortable", items, item => item.Uncomfortable);
                AddCount(row, "temperatureDeadly", items, item => item.TemperatureDeadly);
                AddCount(row, "hungry", items, item => item.Hungry);
                AddCount(row, "readyToBreed", items, item => item.ReadyToBreed);
                AddCount(row, "fullyGrownScales", items, item => item.FullyGrownScales);
                AddCount(row, "mealGrowthEffect", items, item => item.MealGrowthEffect);
                AddCount(row, "mealFullyGrown", items, item => item.MealFullyGrown);
                AddCount(row, "happy", items, item => item.Happy);
                AddCount(row, "branchGrown", items, item => item.BranchGrown);
                AddCount(row, "fruitReady", items, item => item.FruitReady);
                AddCount(row, "growing", items, item => item.Growing);
                AddCount(row, "grown", items, item => item.Grown);
                AddCount(row, "wilting", items, item => item.Wilting);
                AddCount(row, "wiltingWithRoot", items, item => item.WiltingWithRoot);
                AddCount(row, "temperatureNormal", items, item => item.TemperatureNormal);
                rows.Add(row);
            }
            return rows;
        }

        private static void AddCount(JObject row, string key, EntityRecord[] items, Func<EntityRecord, bool?> selector)
        {
            int known = items.Count(item => selector(item).HasValue);
            if (known == 0) return;
            row[key + "Count"] = items.Count(item => selector(item) == true);
            if (known < items.Length) row[key + "KnownCount"] = known;
        }
    }
}
