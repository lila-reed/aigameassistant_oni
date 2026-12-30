using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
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

            // 设施按 CropSeed、WaterSeed、LargeSeed 等类别筛选种子。
            KPrefabID seedPrefabId = seedPrefab.GetComponent<KPrefabID>();
            IReadOnlyList<Tag> acceptedSeedCategories = plot.possibleDepositObjectTags;
            if (seedPrefabId == null || acceptedSeedCategories == null ||
                !acceptedSeedCategories.Any(category => seedPrefabId.HasTag(category)))
            {
                string accepted = acceptedSeedCategories == null || acceptedSeedCategories.Count == 0
                    ? "无可用种子类别"
                    : string.Join("、", acceptedSeedCategories.Select(category => category.Name));
                throw new ArgumentException($"种子类别与种植设施不匹配。该设施的种子类别为 {accepted}");
            }

            // CreateOrder 直接登记搬运订单。先核对 DLC 和设施的附加条件，例如宽农砖的 LargeSeed 规则。
            if (!plot.IsValidEntity(seedPrefab))
                throw new ArgumentException("该设施拒绝这类种子。请核对当前 DLC、种子方向和种植设施条件。");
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

        private static IEnumerable<(float kg, float kelvin)> StoredInputs(Storage storage, Tag tag)
        {
            foreach (var item in storage.items)
            {
                if (item == null || !item.HasTag(tag)) continue;
                var element = item.GetComponent<PrimaryElement>();
                if (element != null) yield return (element.Mass, element.Temperature);
            }
        }

        private static class PlantAgeAccess
        {
            internal static readonly FieldInfo OldAge = typeof(Growing).GetField("oldAge",
                BindingFlags.Instance | BindingFlags.NonPublic);
        }

        /// <summary>只在可见且成熟时读取巨钳蚌的原生开壳条件。</summary>
        private static JObject ReadClamHarvest(ClamHarvestable clam, Growing growing, bool visible)
        {
            bool? closedAndReady = null, grown = null;
            if (visible)
            {
                try
                {
                    if (growing != null) grown = growing.IsGrown();
                    if (grown == true) closedAndReady = clam.IsClosedAndReadyForHarvesting;
                }
                catch (Exception)
                {
                    // 未初始化时保留已读值，开壳条件保持未知。
                }
            }
            return ClamHarvestSnapshot(grown, closedAndReady);
        }

        /// <summary>只读原生老化值。PercentOldAge 在停用时也返回零，不能据此判断开启状态。</summary>
        private static JObject ReadPlantAge(GameObject occupant, Growing growing)
        {
            bool? standard = occupant.GetComponent<StandardCropPlant>() != null;
            if (growing == null) return PlantAgeSnapshot(false, null, null, standard, null, null);
            bool? ripe = null;
            float? progress = null;
            try
            {
                ripe = growing.IsGrown();
                if (growing.shouldGrowOld && ripe == true && PlantAgeAccess.OldAge != null)
                {
                    var oldAge = PlantAgeAccess.OldAge.GetValue(growing) as AmountInstance;
                    if (oldAge != null)
                    {
                        float max = oldAge.GetMax();
                        if (max > 0 && !float.IsInfinity(max) && !float.IsNaN(max))
                            progress = growing.PercentOldAge();
                    }
                }
            }
            catch (Exception)
            {
                // 未初始化或版本不兼容时保留未知，不中断其他农田读数。
            }
            return PlantAgeSnapshot(true, growing.shouldGrowOld, growing.maxAge, standard, ripe, progress);
        }

        /// <summary>把本地实际余量与原生灌溉状态分开。原生标记可能晚于库存变动。</summary>
        private static void AddIrrigation(GameObject occupant, PlantablePlot plot, JObject result)
        {
            var monitor = occupant.GetSMI<IrrigationMonitor.Instance>();
            var inputs = monitor?.def?.consumedElements;
            if (inputs == null || inputs.Length == 0 || monitor.sm == null) return;
            var storage = monitor.sm.resourceStorage.Get<Storage>(monitor);
            var irrigation = new JObject { ["localStorage"] = storage != null && storage.gameObject == plot.gameObject };
            result["irrigation"] = irrigation;
            if (storage == null || storage.gameObject != plot.gameObject) return;
            irrigation["hasCorrectLiquid"] = monitor.sm.hasCorrectLiquid.Get(monitor);
            irrigation["hasIncorrectLiquid"] = monitor.sm.hasIncorrectLiquid.Get(monitor);
            irrigation["enoughCorrectLiquidToRecover"] = monitor.sm.enoughCorrectLiquidToRecover.Get(monitor);

            float? factor = occupant.GetAttributes()?.Get(Db.Get().PlantAttributes.FertilizerUsageMod)?.GetTotalValue();
            var rows = new JArray();
            foreach (var input in inputs)
                rows.Add(IrrigationInput(input.tag.Name, input.massConsumptionRate, factor, StoredInputs(storage, input.tag)));
            irrigation["inputs"] = rows;
        }

        /// <summary>读取种植设施本地储存的固体肥料，不把周围地面物料算作已供肥。</summary>
        private static void AddFertilization(GameObject occupant, PlantablePlot plot, JObject result)
        {
            var monitor = occupant.GetSMI<FertilizationMonitor.Instance>();
            var inputs = monitor?.def?.consumedElements;
            if (inputs == null || inputs.Length == 0 || monitor.sm == null)
            {
                result["fertilization"] = FertilizationSnapshot(false, false, null, null);
                return;
            }

            Storage storage = monitor.sm.fertilizerStorage.Get<Storage>(monitor);
            bool localStorage = storage != null && storage.gameObject == plot.gameObject;
            if (!localStorage)
            {
                result["fertilization"] = FertilizationSnapshot(true, false, null, null);
                return;
            }

            // 该状态由游戏 FertilizationMonitor 更新，可能落后于当前库存；明示为原生状态。
            bool nativeIsFertilized = monitor.sm.isFertilized.Get(monitor);
            var rows = new List<JObject>();
            ManualDeliveryKG[] deliveries = occupant.GetComponents<ManualDeliveryKG>();
            foreach (var input in inputs)
            {
                int sameTagCount = 0, localCount = 0;
                ManualDeliveryKG match = null;
                foreach (var candidate in deliveries)
                {
                    if (candidate == null || candidate.RequestedItemTag != input.tag) continue;
                    sameTagCount++;
                    if (candidate.DebugStorage != storage) continue;
                    localCount++;
                    match = candidate;
                }
                string status = FertilizationDeliveryStatus(sameTagCount, localCount,
                    inputs.Count(candidate => candidate.tag == input.tag));
                JObject row = FertilizationInput(input.tag.Name, input.massConsumptionRate, StoredInputs(storage, input.tag));
                if (status != "valid") match = null;
                row["delivery"] = FertilizationDeliverySnapshot(status, match?.refillMass, match?.Capacity,
                    match?.MinimumMass, match?.FillToMinimumMass, match?.FillToCapacity, match?.IsPaused,
                    match == null ? (bool?)null : match.DebugFetchList != null);
                rows.Add(row);
            }
            result["fertilization"] = FertilizationSnapshot(true, true, nativeIsFertilized, rows);
        }

        /// <summary>读取可见活株的缓存与独立的即时占格。原生压力重算会更新状态并可能触发事件。</summary>
        private static void AddPlantAtmosphere(GameObject occupant, int world, JObject result)
        {
            var pressure = occupant.GetComponent<PressureVulnerable>();
            if (pressure == null)
            {
                result["plantAtmosphere"] = new JObject {
                    ["status"] = "missing", ["currentArea"] = PlantAreaSnapshot(null)
                };
                return;
            }

            var smi = pressure.smi;
            bool initialized = smi != null && smi.sm != null;
            result["plantAtmosphere"] = PlantAtmosphereSnapshot(
                pressure.pressure_sensitive,
                pressure.ExternalPressureState.ToString(), pressure.IsNormal, pressure.IsLethal,
                initialized ? (bool?)smi.sm.safe_element.Get(smi) : null,
                pressure.testAreaElementSafe, pressure.allCellsMustBeSafe,
                pressure.pressureWarning_Low, pressure.pressureLethal_Low,
                pressure.pressureWarning_High, pressure.pressureLethal_High,
                pressure.currentAtmoElement?.id.ToString(),
                initialized ? (float?)smi.sm.pressure.Get(smi) : null);
            result["plantAtmosphere"]["currentArea"] = ReadPlantArea(pressure, world);
        }

        /// <summary>只读已旋转偏移缓存。不可见、跨世界或无法完整读取时不暴露任何格信息。</summary>
        private static JObject ReadPlantArea(PressureVulnerable pressure, int world)
        {
            if (!Grid.IsInitialized() || Grid.WidthInCells <= 0 || Grid.HeightInCells <= 0 ||
                (long)Grid.WidthInCells * Grid.HeightInCells != Grid.CellCount ||
                Grid.Element == null || Grid.Element.Length < Grid.CellCount ||
                Grid.WorldIdx == null || Grid.WorldIdx.Length < Grid.CellCount ||
                Grid.Visible == null || Grid.Visible.Length < Grid.CellCount)
                return PlantAreaSnapshot(null);

            var area = pressure.GetComponent<OccupyArea>();
            // OccupiedCellsOffsets 的 getter 会更新原生缓存，不能用于只读查询。
            CellOffset[] offsets = area == null ? null : area._RotatedOccupiedCellsOffsets;
            int origin = Grid.PosToCell(pressure);
            if (offsets == null || offsets.Length == 0 || !Grid.IsWorldValidCell(origin) ||
                Grid.WorldIdx[origin] != world || !Grid.IsVisible(origin))
                return PlantAreaSnapshot(null);

            Grid.CellToXY(origin, out int originX, out int originY);
            var cells = new PlantAreaCell[offsets.Length];
            for (int i = 0; i < offsets.Length; i++)
            {
                CellOffset offset = offsets[i];
                // OffsetCell 使用线性索引，必须先检查二维坐标以防左右边界回绕。
                long x = (long)originX + offset.x, y = (long)originY + offset.y;
                if (x < 0 || x >= Grid.WidthInCells || y < 0 || y >= Grid.HeightInCells)
                    return PlantAreaSnapshot(null);
                int cell = Grid.OffsetCell(origin, offset);
                if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != world || !Grid.IsVisible(cell))
                    return PlantAreaSnapshot(null);
                Element element = Grid.Element[cell];
                if (element == null) return PlantAreaSnapshot(null);
                bool solid = Grid.IsSolidCell(cell);
                cells[i] = new PlantAreaCell((int)x, (int)y, element.id.ToString(), Grid.Mass[cell],
                    Grid.Temperature[cell], solid, !solid && pressure.IsSafeElement(element));
            }
            return PlantAreaSnapshot(cells);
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
                ["acceptedSeedCategories"] = new JArray((plot.possibleDepositObjectTags ?? Array.Empty<Tag>()).Select(t => t.Name)),
                ["selectedSeed"] = selectedSeed, ["ordered"] = plot.GetActiveRequest != null,
                ["occupied"] = occupant != null };
            // 透明的梯子和工地也会占用建筑层。这里给出朝上两格的现场信息，具体作物仍由原生系统判断。
            if (occupant == null && (string)result["building"] == "PlanterBox")
            {
                var above = new JArray();
                for (int dy = 1; dy <= 2; dy++)
                {
                    int target = Grid.OffsetCell(cell, 0, dy);
                    bool visible = Grid.IsValidCell(target) && Grid.IsWorldValidCell(target) &&
                        Grid.WorldIdx[target] == world && Grid.IsVisible(target);
                    var item = new JObject { ["y"] = y + dy, ["visible"] = visible };
                    if (visible)
                    {
                        GameObject building = Grid.Objects[target, (int)ObjectLayer.Building];
                        item["solid"] = Grid.Solid[target];
                        item["building"] = building == null ? null : building.GetComponent<KPrefabID>()?.PrefabTag.Name;
                        item["underConstruction"] = building != null && building.GetComponent<BuildingUnderConstruction>() != null;
                    }
                    above.Add(item);
                }
                result["above"] = above;
            }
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
                result["age"] = ReadPlantAge(occupant, growing);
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
                var clam = occupant.GetComponent<ClamHarvestable>();
                if (clam != null) result["clamHarvest"] = ReadClamHarvest(clam, growing, plantCellVisible);
                Dictionary<string, float?> careEffects = null;
                Effects effects = plantCellVisible ? occupant.GetComponent<Effects>() : null;
                if (effects != null)
                {
                    careEffects = new Dictionary<string, float?>();
                    foreach (string id in CareEffectIds)
                    {
                        var effect = effects.Get(id);
                        if (effect != null) careEffects[id] = effect.timeRemaining;
                    }
                }
                result["careEffects"] = PlantCareSnapshot(careEffects);
                if (plantCellVisible)
                {
                    AddIrrigation(occupant, plot, result);
                    AddFertilization(occupant, plot, result);
                    AddPlantAtmosphere(occupant, world, result);
                }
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
