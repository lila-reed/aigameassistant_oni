using System;
using System.Linq;
using System.Collections.Generic;
using Klei.AI;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>将游戏实体转换为有限大小的只读 JSON 记录。</summary>
    internal static class EntityData
    {
        /// <summary>可查询实体分组。</summary>
        public static readonly string[] GROUPS = { "duplicants", "buildings", "plants", "critters", "eggs", "items", "storages", "batteries", "generators", "construction", "food", "geysers" };
        /// <summary>单页上限。</summary>
        private const int MAX_LIMIT = 200;

        /// <summary>读取指定分组的分页实体快照；必须从游戏主线程调用。</summary>
        public static JObject Read(string group, int offset, int limit, int? id, EntityFilter filter = default)
        {
            if (Array.IndexOf(GROUPS, group) < 0) throw new ArgumentException("未知实体分组", nameof(group));
            if (offset < 0) throw new ArgumentOutOfRangeException(nameof(offset));
            if (limit < 1 || limit > MAX_LIMIT) throw new ArgumentOutOfRangeException(nameof(limit));
            var items = new JArray();
            int total = 0;
            bool tracksPickup = group == "items" || group == "food" || group == "eggs" || group == "critters";
            var rails = new RailSnapshot();
            foreach (GameObject go in GetObjects(group, filter))
            {
                if (go == null || !Matches(group, go)) continue;
                if (id.HasValue || filter.Prefab != null)
                {
                    var key = go.GetComponent<KPrefabID>();
                    if (id.HasValue && key?.InstanceID != id.Value) continue;
                    if (!filter.Matches(key == null ? go.name : key.PrefabTag.Name)) continue;
                }
                var pickup = tracksPickup ? go.GetComponent<Pickupable>() : null;
                int? railCell = rails.CellOf(pickup);
                // 物品总表仍包括在途实例。可见性与输出坐标必须取自同一处。
                int cell = railCell ?? Grid.PosToCell(pickup != null && pickup.storage != null ? pickup.storage.gameObject : go);
                if (pickup != null && !BuriedMarkers.IsExposed(pickup, cell)) continue;
                // 以轨道或持有者所在格筛选。植物、无 Pickupable 的动物也必须已揭示。
                if (tracksPickup || group == "plants")
                {
                    if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || !filter.Includes(Grid.WorldIdx[cell])) continue;
                    if (ClusterManager.Instance?.GetWorld(Grid.WorldIdx[cell])?.IsDiscovered != true) continue;
                    if (group == "plants" && !Habitat.PlantExposed(go, cell)) continue;
                }
                // 与发现事件一致，在分页和实例回读前剔除迷雾中的泉。
                if (group == "geysers" && (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell)
                    || ClusterManager.Instance?.GetWorld(Grid.WorldIdx[cell])?.IsDiscovered != true)) continue;
                if (total >= offset && items.Count < limit)
                {
                    var row = ToRecord(go, pickup, cell, railCell.HasValue);
                    if (group == "eggs") AddIncubation(row, go);
                    if (group == "geysers" && id.HasValue && row.Value<bool>("analyzed"))
                        row["geotuning"] = GeyserTuning.Read(go.GetComponent<Geyser>(), row);
                    if (group == "plants" && (filter.Prefab != null || id.HasValue))
                        Habitat.AddPlantDetails(go, cell, row);
                    if (group == "critters" && id.HasValue && (pickup == null || pickup.storage == null) && !railCell.HasValue)
                        Habitat.AddSelectedCritterTemperature(go, cell, row);
                    items.Add(row);
                }
                total++;
            }
            return new JObject { ["total"] = total, ["items"] = items };
        }

        /// <summary>根据实体类别选择游戏维护的组件集合，避免全场景对象扫描。</summary>
        private static IEnumerable<GameObject> GetObjects(string group, EntityFilter filter)
        {
            if (group == "food")
                foreach (var food in Components.Edibles) if (food != null) yield return food.gameObject;
            if (group == "geysers")
                foreach (int world in Components.Geysers.GetWorldsIds())
                    foreach (var geyser in Components.Geysers.GetItems(world))
                        if (geyser != null) yield return geyser.gameObject;
            if (group == "duplicants") { foreach (MinionIdentity x in Components.LiveMinionIdentities) if (x != null) yield return x.gameObject; yield break; }
            if (group == "buildings")
                foreach (BuildingComplete x in Components.BuildingCompletes) if (x != null) yield return x.gameObject;
            if (group == "construction")
                foreach (BuildingUnderConstruction x in UnityEngine.Object.FindObjectsByType<BuildingUnderConstruction>(FindObjectsSortMode.None)) if (x != null) yield return x.gameObject;
            if (group == "plants")
                foreach (var plant in Habitat.PlantObjects(filter)) yield return plant;
            if (group == "critters")
                foreach (Brain x in Components.Brains) if (x != null) yield return x.gameObject;
            if (group == "eggs" || group == "items")
                foreach (Pickupable x in Components.Pickupables) if (x != null) yield return x.gameObject;
            if (group == "storages")
                foreach (BuildingComplete x in Components.BuildingCompletes) if (x != null && x.GetComponent<Storage>() != null) yield return x.gameObject;
            if (group == "batteries")
                foreach (Battery x in Components.Batteries) if (x != null) yield return x.gameObject;
            if (group == "generators")
                foreach (Generator x in Components.Generators) if (x != null) yield return x.gameObject;
        }

        /// <summary>过滤共享组件集合中不属于当前分组的对象。</summary>
        private static bool Matches(string group, GameObject go)
        {
            if (group == "buildings") return go.GetComponent<BuildingComplete>() != null;
            if (group == "construction") return go.GetComponent<BuildingUnderConstruction>() != null;
            if (group == "critters") return go.GetComponent<Brain>() != null && go.GetComponent<MinionIdentity>() == null;
            if (group == "eggs") return go.HasTag(GameTags.Egg);
            if (group == "items") return go.GetComponent<Pickupable>() != null && !go.HasTag(GameTags.Egg);
            if (group == "storages") return go.GetComponent<Storage>() != null;
            if (group == "batteries") return go.GetComponent<Battery>() != null;
            if (group == "generators") return go.GetComponent<Generator>() != null;
            return true;
        }

        /// <summary>按实际穿戴状态读装备储罐，区别于呼吸条与仿生人本体氧舱。没有装备代理时保留未知。</summary>
        private static JArray SuitTanks(MinionIdentity minion)
        {
            var link = minion.assignableProxy;
            if (ReferenceEquals(link, null)) return null;
            var proxy = link.Get();
            var slots = proxy == null ? null : proxy.GetComponent<Equipment>()?.Slots;
            if (slots == null) return null;
            var result = new JArray();
            var seen = new HashSet<int>();
            foreach (var slot in slots)
            {
                var wear = slot.assignable as Equippable;
                if (wear == null || !wear.isEquipped || !seen.Add(wear.GetInstanceID())) continue;
                var prefab = wear.GetComponent<KPrefabID>();
                foreach (var tank in wear.GetComponents<SuitTank>())
                {
                    if (tank == null || tank.GetComponent<Storage>() == null) continue;
                    result.Add(JObject.FromObject(new {
                        id = prefab?.InstanceID, prefab = prefab?.PrefabTag.Name,
                        sessionObjectId = tank.GetInstanceID(), elementTag = tank.elementTag.Name,
                        massKg = tank.GetTankAmount(),
                        capacityKg = tank.capacity, needsRecharge = tank.NeedsRecharging()
                    }));
                }
            }
            return result;
        }

        /// <summary>只读当前蛋的原生进度与活力，容器、轨道和孵化器不能只靠所在格判断。</summary>
        internal static void AddIncubation(JObject row, GameObject go)
        {
            row["sessionObjectId"] = go.GetInstanceID();
            var monitor = go.GetSMI<IncubationMonitor.Instance>();
            if (monitor?.sm == null || monitor.incubation == null) return;
            var sm = monitor.sm;
            var stage = monitor.IsInsideState(sm.incubating) ? "incubating" :
                monitor.IsInsideState(sm.suppressed) ? "suppressed" :
                monitor.IsInsideState(sm.hatching_pre) || monitor.IsInsideState(sm.hatching_pst) ? "hatching" :
                monitor.IsInsideState(sm.not_viable) ? "notViable" : "other";
            var info = new JObject {
                ["stage"] = stage,
                ["suppressed"] = sm.isSuppressed.Get(monitor),
                ["inIncubator"] = sm.inIncubator.Get(monitor),
                ["incubatorActive"] = sm.incubatorIsActive.Get(monitor)
            };
            var effects = go.GetComponent<Klei.AI.Effects>();
            if (effects != null) info["songBuff"] = effects.HasEffect("EggSong");
            if (monitor.def != null && monitor.def.spawnedCreature.IsValid)
                info["offspring"] = monitor.def.spawnedCreature.Name;
            AddAmount(info, monitor.incubation);
            if (monitor.viability != null)
            {
                var viability = new JObject();
                AddAmount(viability, monitor.viability);
                if (viability.HasValues) info["viability"] = viability;
            }
            row["incubation"] = info;
        }

        private static void AddAmount(JObject obj, Klei.AI.AmountInstance amount)
        {
            if (HabitatMath.Finite(amount.value)) obj["value"] = amount.value;
            var min = amount.GetMin();
            var max = amount.GetMax();
            if (HabitatMath.Finite(min)) obj["minimum"] = min;
            if (HabitatMath.Finite(max)) obj["maximum"] = max;
            if (amount.deltaAttribute == null) return;
            var delta = amount.GetDelta();
            if (HabitatMath.Finite(delta)) obj["rawDeltaPerSecond"] = delta;
        }

        /// <summary>复制实体的基础标识、位置及常见数值，不序列化 Unity 对象。</summary>
        private static JObject ToRecord(GameObject go, Pickupable pickup, int cell, bool onRail)
        {
            KPrefabID id = go.GetComponent<KPrefabID>();
            PrimaryElement element = go.GetComponent<PrimaryElement>();
            var row = new JObject
            {
                ["id"] = id != null ? id.InstanceID : -1,
                ["prefab"] = id != null ? id.PrefabTag.Name : go.name,
                ["name"] = go.GetComponent<MutantPlant>() is MutantPlant plant && !plant.IsIdentified
                    ? id?.PrefabTag.Name : go.name,
                ["active"] = go.activeInHierarchy
            };
            if (pickup != null)
            {
                Storage owner = pickup.storage;
                row["location"] = onRail ? "conveyor" : owner != null
                    ? (owner.GetComponent<MinionIdentity>() == null ? "storage" : "carried")
                    : go.GetComponent<Brain>() == null ? "ground" : "free";
                if (owner != null)
                {
                    var key = owner.GetComponent<KPrefabID>();
                    row["storageOwnerPrefab"] = key?.PrefabTag.Name;
                    row["storageId"] = key?.InstanceID;
                }
            }
            if (Grid.IsValidCell(cell))
            {
                int x, y;
                Grid.CellToXY(cell, out x, out y);
                row["cell"] = cell; row["x"] = x; row["y"] = y;
                if (Grid.WorldIdx != null && cell >= 0 && cell < Grid.WorldIdx.Length) row["world"] = Grid.WorldIdx[cell];
            }
            if (element != null)
            {
                row["element"] = element.ElementID.ToString();
                row["massKg"] = element.Mass;
                row["temperatureK"] = element.Temperature;
            }
            var minion = go.GetComponent<MinionIdentity>();
            if (minion != null)
            {
                row["name"] = minion.GetProperName(); row["gender"] = minion.gender;
                row["suitTanks"] = SuitTanks(minion);
                Modifiers modifiers = minion.GetComponent<Modifiers>();
                if (modifiers?.sicknesses != null)
                {
                    var diseases = new JArray();
                    foreach (SicknessInstance infection in modifiers.sicknesses.ModifierList)
                        if (infection?.Sickness != null) diseases.Add(infection.Sickness.Id);
                    row["infected"] = modifiers.sicknesses.IsInfected();
                    row["sicknesses"] = diseases;
                }
                if (element != null) row["surfaceGermCount"] = element.DiseaseCount;
                if (modifiers != null && modifiers.amounts != null)
                {
                    AddAmount(row, modifiers.amounts, "Stress", "stress");
                    AddAmount(row, modifiers.amounts, "Calories", "calories");
                    AddAmount(row, modifiers.amounts, "Breath", "breath");
                    AddAmount(row, modifiers.amounts, "Bladder", "bladder");
                    AddAmount(row, modifiers.amounts, "RadiationBalance", "radiationBalance");
                    AddAmount(row, modifiers.amounts, "BionicOxygenTank", "bionicOxygenTank");
                    AddStamina(row, modifiers.amounts.Get("Stamina"));
                }
                var resume = go.GetComponent<MinionResume>();
                if (resume != null)
                {
                    row["experience"] = resume.TotalExperienceGained;
                    row["skillPoints"] = resume.AvailableSkillpoints;
                    row["mastered"] = new JArray(resume.MasteryBySkillID.Where(pair => pair.Value).Select(pair => pair.Key));
                }
                var driver = go.GetComponent<ChoreDriver>();
                if (driver != null) row["chore"] = driver.GetCurrentChore()?.choreType?.Id;
                Health health = minion.GetComponent<Health>();
                if (health != null && health.GetAmountInstance != null) { row["health"] = health.GetAmountInstance.value; row["healthMax"] = health.maxHitPoints; }
            }
            var edible = go.GetComponent<Edible>();
            if (edible != null)
            {
                row["kcal"] = edible.Calories / 1000f;
                row["quality"] = edible.GetQuality();
                row["foodId"] = edible.FoodID;
            }
            var geyser = go.GetComponent<Geyser>();
            if (geyser != null && geyser.configuration != null)
            {
                var config = geyser.configuration;
                row["emission"] = config.GetElement().ToString();
                row["outputK"] = config.GetTemperature();
                row["kgPerSecond"] = config.GetEmitRate();
                row["eruptionSeconds"] = config.GetOnDuration();
                row["intervalSeconds"] = config.GetIterationLength();
                row["yearSeconds"] = config.GetYearLength();
                row["activeSeconds"] = config.GetYearOnDuration();
                bool dormant = geyser.ShouldGoDormant();
                row["dormant"] = dormant;
                if (Grid.IsValidCell(cell) && Grid.IsVisible(cell))
                {
                    double average = config.GetAverageEmission();
                    if (GeyserDataMath.Finite(average)) row["averageKgPerSecond"] = average;
                    var activeAverage = GeyserDataMath.ActiveAverageKgPerSecond(average, config.GetYearPercent());
                    if (activeAverage.HasValue) row["activeAverageKgPerSecond"] = activeAverage.Value;

                    var eruptionMass = GeyserDataMath.EruptionMassKg(config.GetEmitRate(), config.GetOnDuration());
                    if (eruptionMass.HasValue) row["eruptionMassKg"] = eruptionMass.Value;
                    double maxPressure = config.GetMaxPressure();
                    if (GeyserDataMath.Finite(maxPressure)) row["maxPressureKg"] = maxPressure;

                    row["geotunerCount"] = geyser.GetAmountOfGeotunersAffectingThisGeyser();
                    row["assignedGeotunerCount"] = geyser.GetAmountOfGeotunersPointingThisGeyser();
                    var studyable = go.GetComponent<Studyable>();
                    if (studyable != null) row["analyzed"] = studyable.Studied;
                    if (studyable != null && studyable.Studied)
                    {
                        // 活跃季剩余时间独立于单次喷发，不用短周期推算休眠。
                        double remaining = dormant ? geyser.RemainingDormantTime() : geyser.RemainingActiveTime();
                        if (GeyserDataMath.Finite(remaining) && remaining >= 0d)
                            row[dormant ? "dormantRemainingSeconds" : "activeRemainingSeconds"] = remaining;
                    }

                    double eruptionRemaining = geyser.RemainingEruptTime();
                    bool eruptionWindow = GeyserDataMath.IsEruptionWindow(dormant, eruptionRemaining);
                    row["eruptionWindow"] = eruptionWindow;
                    if (eruptionWindow) row["eruptionRemainingSeconds"] = eruptionRemaining;
                    var emitter = go.GetComponent<ElementEmitter>();
                    if (emitter != null)
                    {
                        row["emitterActive"] = emitter.IsSimActive;
                        row["emissionBlocked"] = emitter.isEmitterBlocked;
                    }

                    int outputCell = Grid.OffsetCell(cell, geyser.outputOffset.x, geyser.outputOffset.y);
                    if (Grid.IsWorldValidCell(outputCell) && Grid.WorldIdx[outputCell] == Grid.WorldIdx[cell] && Grid.IsVisible(outputCell))
                    {
                        Grid.CellToXY(outputCell, out int outputX, out int outputY);
                        row["outputX"] = outputX;
                        row["outputY"] = outputY;
                        var material = Grid.Element[outputCell];
                        if (material != null)
                            row["outlet"] = GeyserDataMath.Outlet(material.id.ToString(), Grid.Mass[outputCell],
                                Grid.Temperature[outputCell], Grid.Solid[outputCell], Grid.Foundation[outputCell]);
                    }
                }
            }
            var harvest = go.GetComponent<HarvestDesignatable>();
            if (harvest != null)
            {
                row["autoHarvest"] = harvest.HarvestWhenReady;
                row["markedForHarvest"] = harvest.MarkedForHarvest;
                // 野生植株没有种植箱，仍需用和收获订单相同的原生条件判断现在能否下单。
                var readyCrop = go.GetComponent<Harvestable>();
                row["canHarvest"] = readyCrop != null && readyCrop.CanBeHarvested;
                var uprootable = go.GetComponent<Uprootable>();
                if (uprootable != null) row["markedForUproot"] = uprootable.IsMarkedForUproot;
                var growth = go.GetComponent<Growing>();
                if (growth != null)
                {
                    row["grown"] = growth.IsGrown();
                    row["growthPercent"] = growth.PercentGrown();
                }
            }
            var building = go.GetComponent<Building>();
            if (building != null)
            {
                row["building"] = true;
                row["buildingState"] = go.GetComponent<BuildingUnderConstruction>() != null ? "under_construction" : "complete";
                if (building.Def != null) row["buildingId"] = building.Def.PrefabID;
                var hp = go.GetComponent<BuildingHP>();
                if (hp != null) { row["hitPoints"] = hp.HitPoints; row["maxHitPoints"] = hp.MaxHitPoints; }
                var button = go.GetComponent<BuildingEnabledButton>();
                if (button != null) row["enabled"] = button.IsEnabled;
                var decom = go.GetComponent<Deconstructable>();
                if (decom != null) row["deconstruct"] = decom.IsMarkedForDeconstruction();
                Operational operational = go.GetComponent<Operational>();
                if (operational != null) row["operational"] = operational.IsOperational;
            }
            var priority = go.GetComponent<Prioritizable>();
            if (priority != null) row["priority"] = priority.GetMasterPriority().priority_value;
            Battery battery = go.GetComponent<Battery>();
            if (battery != null) { row["joules"] = battery.JoulesAvailable; row["capacityJoules"] = battery.Capacity; }
            Storage storage = go.GetComponent<Storage>();
            if (storage != null)
            {
                row["storageCapacityKg"] = storage.capacityKg;
                row["storedKg"] = storage.MassStored();
                row["storedItems"] = storage.Count;
            }
            Generator generator = go.GetComponent<Generator>();
            if (generator != null) { row["joules"] = generator.JoulesAvailable; row["wattage"] = generator.WattageRating; }
            return row;
        }

        // 仅展示当前数值与原生速率。附加修正可能随工作或环境切换，不能把瞬时速率当成全天均值。
        private static void AddStamina(JObject row, AmountInstance stamina)
        {
            if (stamina == null) return;
            row["stamina"] = stamina.value;
            var attribute = stamina.deltaAttribute;
            if (attribute == null) return;
            var rate = stamina.GetDelta();
            if (HabitatMath.Finite(rate)) row["staminaDeltaPerSecond"] = rate;
            if (attribute.Modifiers.Count < 2) return;
            var modifiers = new JArray();
            for (var i = 0; i < attribute.Modifiers.Count && modifiers.Count < 12; i++)
            {
                var modifier = attribute.Modifiers[i];
                if (modifier.UIOnly || !HabitatMath.Finite(modifier.Value) || modifier.Value == 0) continue;
                var item = new JObject { ["value"] = modifier.Value, ["multiplier"] = modifier.IsMultiplier };
                // 动态本地化回调可能依赖 UI，上报已有文本即可。
                var source = modifier.Description;
                if (!string.IsNullOrEmpty(source)) item["source"] = source.Length <= 96 ? source : source.Substring(0, 96);
                modifiers.Add(item);
            }
            if (modifiers.Count > 0) row["staminaModifiers"] = modifiers;
            if (modifiers.Count == 12 && attribute.Modifiers.Count > 12) row["staminaModifiersMayBePartial"] = true;
        }

        /// <summary>按游戏内 Amount 标识读取复制人状态；不存在的可选数值会被略过。</summary>
        private static void AddAmount(JObject row, Klei.AI.Amounts amounts, string id, string key)
        {
            var amount = amounts.Get(id);
            if (amount != null) row[key] = amount.value;
        }
    }
}


