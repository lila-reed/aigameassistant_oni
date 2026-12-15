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
        public static JObject Read(string group, int offset, int limit, int? id)
        {
            if (Array.IndexOf(GROUPS, group) < 0) throw new ArgumentException("未知实体分组", nameof(group));
            if (offset < 0) throw new ArgumentOutOfRangeException(nameof(offset));
            if (limit < 1 || limit > MAX_LIMIT) throw new ArgumentOutOfRangeException(nameof(limit));
            var items = new JArray();
            int total = 0;
            foreach (GameObject go in GetObjects(group))
            {
                if (go == null || !Matches(group, go)) continue;
                if (id.HasValue && go.GetComponent<KPrefabID>()?.InstanceID != id.Value) continue;
                if (total >= offset && items.Count < limit) items.Add(ToRecord(go));
                total++;
            }
            return new JObject { ["total"] = total, ["items"] = items };
        }

        /// <summary>根据实体类别选择游戏维护的组件集合，避免全场景对象扫描。</summary>
        private static IEnumerable<GameObject> GetObjects(string group)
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
                foreach (Harvestable x in Components.Harvestables) if (x != null) yield return x.gameObject;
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
            if (group == "plants") return go.GetComponent<Harvestable>() != null;
            if (group == "critters") return go.GetComponent<Brain>() != null && go.GetComponent<MinionIdentity>() == null;
            if (group == "eggs") return go.HasTag(GameTags.Egg);
            if (group == "items") return go.GetComponent<Pickupable>() != null && !go.HasTag(GameTags.Egg);
            if (group == "storages") return go.GetComponent<Storage>() != null;
            if (group == "batteries") return go.GetComponent<Battery>() != null;
            if (group == "generators") return go.GetComponent<Generator>() != null;
            return true;
        }

        /// <summary>复制实体的基础标识、位置及常见数值，不序列化 Unity 对象。</summary>
        private static JObject ToRecord(GameObject go)
        {
            int cell = Grid.PosToCell(go.transform.GetPosition());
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
                    AddAmount(row, modifiers.amounts, "Stamina", "stamina");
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
                row["dormant"] = geyser.ShouldGoDormant();
            }
            var harvest = go.GetComponent<HarvestDesignatable>();
            if (harvest != null)
            {
                row["autoHarvest"] = harvest.HarvestWhenReady;
                row["markedForHarvest"] = harvest.MarkedForHarvest;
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

        /// <summary>按游戏内 Amount 标识读取复制人状态；不存在的可选数值会被略过。</summary>
        private static void AddAmount(JObject row, Klei.AI.Amounts amounts, string id, string key)
        {
            var amount = amounts.Get(id);
            if (amount != null) row[key] = amount.value;
        }
    }
}


