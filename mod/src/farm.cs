using System;
using System.Collections.Generic;
using System.Linq;
using Klei.AI;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>通过原生种植箱订单管理作物，并精确读取种植与生长状态。</summary>
    internal static partial class Farm
    {
        /// <summary>校验世界坐标，并返回世界格编号。</summary>
        private static int Cell(JObject args)
        {
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world || ClusterManager.Instance.activeWorldId != world)
                throw new ArgumentException("坐标不属于指定世界");
            return cell;
        }

        /// <summary>给指定种植箱或农砖下达原生取种、种植订单。</summary>
        internal static JObject Plant(JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "seed", "originalOnly");
            int cell = Cell(args);
            string seedId = McpInput.Text(args, "seed");
            if (args["originalOnly"] != null && args["originalOnly"].Type != JTokenType.Boolean)
                throw new ArgumentException("originalOnly must be boolean");
            bool originalOnly = args["originalOnly"] != null && (bool)args["originalOnly"];
            Tag seedTag = TagManager.Create(seedId);
            GameObject seedPrefab = Assets.GetPrefab(seedTag);
            PlantableSeed seed = seedPrefab == null ? null : seedPrefab.GetComponent<PlantableSeed>();
            if (seed == null || seed.PlantID == Tag.Invalid)
                throw new ArgumentException("指定 ID 不是可种植种子");

            PlantablePlot plot = Components.PlantablePlots.GetItems((int)args["world"])
                .FirstOrDefault(p => p != null && Grid.PosToCell(p.transform.GetPosition()) == cell);
            if (plot == null) throw new ArgumentException("指定位置没有已建成的种植箱或农砖");
            if (plot.Occupant != null) throw new InvalidOperationException("种植位置已有作物");
            if (seed.Direction != plot.Direction) throw new ArgumentException("种子方向与种植设施不匹配");

            // CreateOrder 是游戏原生流程，会按种植箱过滤条件校验并向复制人请求库存种子。
            if (plot.GetActiveRequest != null) throw new InvalidOperationException("Already ordered");
            Tag requestedSubspecies = Tag.Invalid;
            if (originalOnly && DlcManager.FeaturePlantMutationsEnabled())
            {
                PlantSubSpeciesCatalog catalog = PlantSubSpeciesCatalog.Instance;
                if (catalog == null) throw new InvalidOperationException("The native plant mutation catalog is unavailable");
                if (seedPrefab.GetComponent<MutantPlant>() != null)
                {
                    PlantSubSpeciesCatalog.SubSpeciesInfo original;
                    if (!catalog.GetOriginalSubSpecies(seed.PlantID, out original) || !original.IsValid)
                        throw new InvalidOperationException("The native catalog cannot confirm an original subspecies for this plant");
                    requestedSubspecies = original.ID;
                }
                if (!catalog.IsValidPlantableSeed(seedTag, requestedSubspecies))
                    throw new InvalidOperationException("The native catalog rejected the original seed selection");

                // PlanterSideScreen enables a seed group only when native world inventory reports stock.
                WorldContainer seedWorld = plot.GetMyWorld();
                if (seedWorld == null || seedWorld.worldInventory == null ||
                    seedWorld.worldInventory.GetCountWithAdditionalTag(seedTag, requestedSubspecies, seedWorld.IsModuleInterior) <= 0)
                    throw new InvalidOperationException("No matching original seed is available in this world inventory");
            }

            // 使用与种植界面相同的原生容器工单；原始亚种标签可阻止变异种子满足仅原种请求。
            plot.CreateOrder(seedTag, requestedSubspecies);
            if (plot.GetActiveRequest == null) throw new InvalidOperationException("Native planting order rejected");
            return new JObject { ["world"] = (int)args["world"], ["x"] = (int)args["x"], ["y"] = (int)args["y"],
                ["seed"] = seedId, ["plant"] = seed.PlantID.Name,
                ["originalOnly"] = originalOnly,
                ["requestedSubspecies"] = requestedSubspecies.IsValid ? (JToken)new JValue(requestedSubspecies.Name) : JValue.CreateNull(),
                ["ordered"] = plot.GetActiveRequest != null };
        }

        /// <summary>只通过种植设施的原生入口，为指定植株下达普通复制人铲除工作单。</summary>
        internal static JObject Uproot(JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "plantId");
            int cell = Cell(args);
            int world = (int)args["world"];
            int plantId = McpInput.Int(args, "plantId", 1, int.MaxValue);
            PlantablePlot plot = Components.PlantablePlots.GetItems(world)
                .FirstOrDefault(p => p != null && Grid.PosToCell(p.transform.GetPosition()) == cell);
            GameObject occupant = plot == null ? null : plot.Occupant;
            KPrefabID prefab = occupant == null ? null : occupant.GetComponent<KPrefabID>();
            if (plot == null || occupant == null || prefab == null || prefab.InstanceID != plantId)
                throw new InvalidOperationException("The specified plant is not the visible occupant of this planter");
            if (DebugHandler.InstantBuildMode)
                throw new InvalidOperationException("Uproot orders are disabled while instant-build mode is active");
            Uprootable uprootable = occupant.GetComponent<Uprootable>();
            if (uprootable == null || !uprootable.CanUproot())
                throw new InvalidOperationException("The specified plant cannot be uprooted through the native order");
            if (uprootable.IsMarkedForUproot)
                throw new InvalidOperationException("The specified plant is already marked for uprooting");

            bool canceledPlantingOrder = plot.GetActiveRequest != null;
            if (canceledPlantingOrder) plot.CancelActiveRequest();
            // 原生种植设施入口会委托给 Uprootable.MarkForUproot(true)，不直接销毁植株。
            plot.OrderRemoveOccupant();
            if (!uprootable.IsMarkedForUproot)
                throw new InvalidOperationException("The native planter did not accept the uproot order");

            JObject result = Read(new JObject { ["group"] = "farm", ["world"] = world,
                ["x"] = (int)args["x"], ["y"] = (int)args["y"] });
            result["action"] = "uproot_ordered";
            result["plantId"] = plantId;
            result["plantingOrderCanceled"] = canceledPlantingOrder;
            return result;
        }

        /// <summary>读取指定格种植设施的种子订单、实际作物、生长与停滞状态。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y");
            if (McpInput.Text(query, "group") != "farm") throw new ArgumentException("group 必须为 farm");
            int cell = Cell(query);
            int world = (int)query["world"];
            PlantablePlot plot = Components.PlantablePlots.GetItems(world)
                .FirstOrDefault(p => p != null && Grid.PosToCell(p.transform.GetPosition()) == cell);
            int x = (int)query["x"], y = (int)query["y"];
            if (plot == null) return new JObject { ["group"] = "farm", ["world"] = world, ["x"] = x, ["y"] = y, ["exists"] = false };

            GameObject occupant = plot.Occupant;
            Growing growing = occupant == null ? null : occupant.GetComponent<Growing>();
            SeedProducer producer = occupant == null ? null : occupant.GetComponent<SeedProducer>();
            string selectedSeed = plot.requestedEntityTag.IsValid ? plot.requestedEntityTag.Name : null;
            var result = new JObject { ["group"] = "farm", ["world"] = world, ["x"] = x, ["y"] = y,
                ["exists"] = true, ["building"] = plot.GetComponent<KPrefabID>()?.PrefabTag.Name,
                ["selectedSeed"] = selectedSeed, ["ordered"] = plot.GetActiveRequest != null,
                ["occupied"] = occupant != null };
            if (occupant != null)
            {
                result["plant"] = occupant.GetComponent<KPrefabID>()?.PrefabTag.Name;
                result["plantId"] = occupant.GetComponent<KPrefabID>()?.InstanceID;
                result["seed"] = producer?.seedInfo.seedId;
                result["crop"] = growing?.GetCropComponent()?.primaryCropId;
                result["canGrow"] = growing?.CanGrow();
                result["growing"] = growing?.IsGrowing();
                result["grown"] = growing?.IsGrown();
                result["growthPercent"] = growing == null ? (JToken)null : JToken.FromObject(growing.PercentGrown());
                result["harvestProgress"] = growing == null ? (JToken)null : JToken.FromObject(growing.PercentOfCurrentHarvest());
                result["stalled"] = growing != null && growing.smi != null && growing.smi.IsInsideState(growing.smi.sm.stalled);
                // 装饰植物没有 Growing。游戏实际按 WiltCondition 与装饰标签刷新房间。
                var wilt = occupant.GetComponent<WiltCondition>();
                var reasons = new List<WiltCondition.Condition>();
                wilt?.CurrentWiltSources(reasons);
                result["wilting"] = wilt != null ? (JToken)wilt.IsWilting()
                    : growing?.smi != null ? (JToken)growing.smi.IsWilting() : JValue.CreateNull();
                result["wiltSources"] = new JArray(reasons.Select(reason => reason.ToString()));
                result["decoration"] = occupant.HasTag(GameTags.Decoration);
                result["temperatureK"] = occupant.GetComponent<PrimaryElement>()?.Temperature;
                Uprootable uprootable = occupant.GetComponent<Uprootable>();
                result["canUproot"] = uprootable == null ? (JToken)JValue.CreateNull() : new JValue(uprootable.CanUproot());
                result["isMarkedForUproot"] = uprootable == null ? (JToken)JValue.CreateNull() : new JValue(uprootable.IsMarkedForUproot);

                MutantPlant mutant = occupant.GetComponent<MutantPlant>();
                result["isMutant"] = mutant != null && !mutant.IsOriginal;
                result["mutationDataAvailable"] = mutant != null;
                result["mutationIdentified"] = mutant == null ? (JToken)JValue.CreateNull() : new JValue(mutant.IsIdentified);
                if (mutant != null && mutant.IsIdentified)
                {
                    result["mutationSpeciesId"] = mutant.SpeciesID.Name;
                    result["mutationSubspeciesId"] = mutant.SubSpeciesID.Name;
                    result["mutationIds"] = new JArray(mutant.MutationIDs ?? new List<string>());
                }
                else
                {
                    result["mutationSpeciesId"] = null;
                    result["mutationSubspeciesId"] = null;
                    result["mutationIds"] = null;
                }

                // 两个原生需求状态机都以植株 GameObject 的格子取环境值；先确认该格可见再读取当前值。
                int plantCell = Grid.PosToCell(occupant);
                bool plantCellVisible = Grid.IsWorldValidCell(plantCell) && Grid.WorldIdx[plantCell] == world && Grid.IsVisible(plantCell);
                IlluminationVulnerable illumination = occupant.GetComponent<IlluminationVulnerable>();
                if (illumination == null)
                    result["lightRequirement"] = null;
                else if (!plantCellVisible)
                    result["lightRequirement"] = new JObject {
                        ["minimumLux"] = illumination.prefersDarkness ? 0 : illumination.LightIntensityThreshold,
                        ["maximumLux"] = illumination.prefersDarkness ? (JToken)new JValue(0) : JValue.CreateNull(),
                        ["prefersDarkness"] = illumination.prefersDarkness,
                        ["currentLux"] = null, ["status"] = null
                    };
                else
                {
                    int currentLux = Grid.LightIntensity[plantCell];
                    int minimumLux = illumination.LightIntensityThreshold;
                    string lightStatus = illumination.prefersDarkness
                        ? currentLux == 0 ? "comfortable" : "too_high"
                        : currentLux < minimumLux ? "too_low" : "comfortable";
                    result["lightRequirement"] = new JObject {
                        ["minimumLux"] = illumination.prefersDarkness ? 0 : minimumLux,
                        ["maximumLux"] = illumination.prefersDarkness ? (JToken)new JValue(0) : JValue.CreateNull(),
                        ["prefersDarkness"] = illumination.prefersDarkness,
                        ["currentLux"] = currentLux,
                        ["status"] = lightStatus
                    };
                }

                RadiationVulnerable.StatesInstance radiationVulnerable = occupant.GetSMI<RadiationVulnerable.StatesInstance>();
                Modifiers modifiers = occupant.GetComponent<Modifiers>();
                Attributes attributes = modifiers == null ? null : modifiers.attributes;
                AttributeInstance minRadiation = attributes == null ? null : attributes.Get(Db.Get().PlantAttributes.MinRadiationThreshold);
                AttributeInstance maxRadiation = attributes == null ? null : attributes.Get(Db.Get().PlantAttributes.MaxRadiationThreshold);
                if (radiationVulnerable == null || minRadiation == null || maxRadiation == null)
                    result["radiationRequirement"] = null;
                else if (!plantCellVisible)
                    result["radiationRequirement"] = new JObject {
                        ["minimum"] = minRadiation.GetTotalValue(), ["maximum"] = maxRadiation.GetTotalValue(),
                        ["current"] = null, ["status"] = null
                    };
                else
                {
                    float currentRadiation = Grid.Radiation[plantCell];
                    float minimumRads = minRadiation.GetTotalValue();
                    float maximumRads = maxRadiation.GetTotalValue();
                    string radiationStatus = currentRadiation < minimumRads ? "too_low"
                        : currentRadiation > maximumRads ? "too_high" : "comfortable";
                    result["radiationRequirement"] = new JObject {
                        ["minimum"] = minimumRads, ["maximum"] = maximumRads,
                        ["current"] = currentRadiation, ["status"] = radiationStatus
                    };
                }
            }
            return result;
        }
    }
}
