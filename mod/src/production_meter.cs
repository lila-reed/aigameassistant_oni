using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;
using MeterHandle = HandleVector<int>.Handle;

namespace Lila.OniMcp
{
    /// <summary>基于游戏原生模拟回调的会话内产耗计量；不向游戏发送操作。</summary>
    internal static class ProductionMeter
    {
        private const string HarmonyId = "Lila.OniMcp.ProductionMeter";
        private const string RefineryHarmonyId = "Lila.OniMcp.ProductionMeter.RefineryOutput";
        private const int MaxRegionCells = 256;
        private static readonly Dictionary<MeterHandle, Binding> Handles = new Dictionary<MeterHandle, Binding>();
        private static readonly Dictionary<int, List<MeterHandle>> OwnerHandles = new Dictionary<int, List<MeterHandle>>();
        private static readonly Dictionary<string, Counter> Totals = new Dictionary<string, Counter>(StringComparer.Ordinal);
        private static readonly Dictionary<int, JObject> Sources = new Dictionary<int, JObject>();
        private static readonly Dictionary<string, JouleCounter> Joules = new Dictionary<string, JouleCounter>(StringComparer.Ordinal);
        private static readonly Dictionary<string, FoodCounter> Food = new Dictionary<string, FoodCounter>(StringComparer.Ordinal);
        private static readonly HashSet<int> FoodCoverageIncompleteWorlds = new HashSet<int>();
        private static readonly Dictionary<object, PowerTarget> PowerTargets = new Dictionary<object, PowerTarget>();
        private static readonly RefineryOutputLedger RefineryOutputs = new RefineryOutputLedger();
        private static bool foodCoverageUnknownWorld;
        private static bool installed;
        private static bool refineryOutputInstalled;
        private static bool refineryOutputInstallAttempted;
        private static string refineryOutputInstallFault;
        private static string generation = Guid.NewGuid().ToString("N");
        private static string generationReason = "install";

        private sealed class Binding
        {
            internal int id, world, x, y;
            internal string prefab, flow, element;
            internal float configuredRate;
            internal Component moving;
            internal bool duplicant;
        }

        private sealed class Counter
        {
            internal Binding binding;
            internal double kg;
        }

        private sealed class JouleCounter
        {
            internal int id, world, x, y;
            internal string prefab, channel;
            internal double joules;
        }

        private sealed class FoodCounter
        {
            internal int dupeId, world, x, y;
            internal string dupe, food, foodPrefab;
            internal double kcal;
        }

        private sealed class PowerTarget
        {
            internal int id, world, x, y;
            internal string prefab;
        }

        /// <summary>安装独立补丁；缺少预期游戏 API 时完全撤销本计量器补丁。</summary>
        internal static bool Install(Harmony harmony)
        {
            if (installed) { InstallRefineryOutput(); return true; }
            if (harmony == null) return false;
            InstallRefineryOutput();
            var owner = new Harmony(HarmonyId);
            try
            {
                Type accumulators = AccessTools.TypeByName("Accumulators");
                Type converter = AccessTools.TypeByName("ElementConverter");
                Type breather = AccessTools.TypeByName("OxygenBreather");
                MethodInfo accumulate = accumulators == null ? null : AccessTools.Method(accumulators, "Accumulate");
                MethodInfo converterSpawn = converter == null ? null : AccessTools.Method(converter, "OnSpawn");
                MethodInfo converterClean = converter == null ? null : AccessTools.Method(converter, "OnCleanUp");
                MethodInfo breatherSpawn = breather == null ? null : AccessTools.Method(breather, "OnSpawn");
                Type circuit = AccessTools.TypeByName("CircuitManager");
                Type generator = AccessTools.TypeByName("Generator");
                Type edible = AccessTools.TypeByName("Edible");
                Type energyConsumer = AccessTools.TypeByName("EnergyConsumer");
                Type battery = AccessTools.TypeByName("Battery");
                MethodInfo fromGenerator = circuit == null ? null : AccessTools.Method(circuit, "PowerFromGenerator");
                MethodInfo fromBatteries = circuit == null ? null : AccessTools.Method(circuit, "PowerFromBatteries");
                MethodInfo generated = generator == null ? null : AccessTools.Method(generator, "GenerateJoules");
                MethodInfo ate = edible == null ? null : AccessTools.Method(edible, "OnTickConsume");
                MethodInfo consumerSpawn = energyConsumer == null ? null : AccessTools.Method(energyConsumer, "OnSpawn");
                MethodInfo consumerClean = energyConsumer == null ? null : AccessTools.Method(energyConsumer, "OnCleanUp");
                MethodInfo batterySpawn = battery == null ? null : AccessTools.Method(battery, "OnSpawn");
                MethodInfo batteryClean = battery == null ? null : AccessTools.Method(battery, "OnCleanUp");
                MethodInfo generatorSpawn = generator == null ? null : AccessTools.Method(generator, "OnSpawn");
                MethodInfo generatorClean = generator == null ? null : AccessTools.Method(generator, "OnCleanUp");
                if (accumulate == null || converterSpawn == null || converterClean == null || breatherSpawn == null)
                    throw new MissingMethodException("U60 production metering methods are unavailable");
                if (fromGenerator == null || fromBatteries == null || generated == null || ate == null)
                    throw new MissingMethodException("U60 power/food metering methods are unavailable");
                if (consumerSpawn == null || consumerClean == null || batterySpawn == null || batteryClean == null || generatorSpawn == null || generatorClean == null)
                    throw new MissingMethodException("U60 power lifecycle methods are unavailable");
                MethodInfo breatherClean = AccessTools.Method(breather, "OnCleanUp");
                if (breatherClean == null) throw new MissingMethodException("OxygenBreather.OnCleanUp is unavailable");
                owner.Patch(accumulate, postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(AccumulatePostfix))));
                owner.Patch(converterSpawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(ConverterSpawnPostfix))));
                owner.Patch(converterClean, prefix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(ConverterCleanupPrefix))));
                owner.Patch(breatherSpawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(BreatherSpawnPostfix))));
                owner.Patch(breatherClean, prefix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(BreatherCleanupPrefix))));
                owner.Patch(fromGenerator, prefix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(RequestPrefix))),
                    postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(GeneratorSupplyPostfix))));
                owner.Patch(fromBatteries, prefix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(RequestPrefix))),
                    postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(StoredSupplyPostfix))));
                owner.Patch(generated, postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(GenerationPostfix))));
                owner.Patch(ate, prefix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(FoodConsumePrefix))),
                    postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(FoodConsumePostfix))));
                owner.Patch(consumerSpawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(PowerTargetSpawnPostfix))));
                owner.Patch(consumerClean, prefix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(PowerTargetCleanupPrefix))));
                owner.Patch(batterySpawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(PowerTargetSpawnPostfix))));
                owner.Patch(batteryClean, prefix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(PowerTargetCleanupPrefix))));
                owner.Patch(generatorSpawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(PowerTargetSpawnPostfix))));
                owner.Patch(generatorClean, prefix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(PowerTargetCleanupPrefix))));
                installed = true;
                return true;
            }
            catch (Exception error)
            {
                try { owner.UnpatchAll(HarmonyId); } catch { }
                Debug.LogWarning("[Lila.OniMcp] ProductionMeter unavailable: " + error.Message);
                return false;
            }
        }

        /// <summary>由存档切换生命周期调用；清零所有会话累计，防止跨档混算。</summary>
        internal static void Reset(string reason = "save-session-change")
        {
            Totals.Clear();
            Joules.Clear();
            Food.Clear();
            FoodCoverageIncompleteWorlds.Clear();
            foodCoverageUnknownWorld = false;
            PowerTargets.Clear();
            RefineryOutputs.Reset();
            generation = Guid.NewGuid().ToString("N");
            generationReason = reason ?? "unspecified";
            // 调用方须在读档切换前重置；新档组件 OnSpawn 将重新建立映射。
            Handles.Clear();
            OwnerHandles.Clear();
            Sources.Clear();
        }

        /// <summary>查询实际计数与可选的可见区域库存快照。</summary>
        internal static JObject Read(JObject query)
        {
            query = query ?? new JObject();
            string op = (string)query["op"] ?? "counters";
            if (op == "region") return ReadRegion(query);
            if (op != "counters") throw new ArgumentException("production_meter op must be counters or region");
            int? world = query["world"] == null ? (int?)null : Int(query, "world", 0, 254);
            var counters = new JArray();
            foreach (var pair in Totals.OrderBy(p => p.Key, StringComparer.Ordinal))
            {
                Counter value = pair.Value;
                if (world.HasValue && value.binding.world != world.Value) continue;
                if (!IsVisible(value.binding.world, value.binding.x, value.binding.y)) continue;
                counters.Add(new JObject {
                    ["world"] = value.binding.world, ["buildingId"] = value.binding.id,
                    ["x"] = value.binding.x, ["y"] = value.binding.y, ["prefab"] = value.binding.prefab, ["flow"] = value.binding.flow,
                    ["element"] = value.binding.element, ["actualSinceResetKg"] = value.kg,
                    ["duplicant"] = value.binding.duplicant,
                    ["configuredRateKgPerSecond"] = value.binding.configuredRate,
                    ["rateMeaning"] = "building-configured; not actual throughput"
                });
            }
            var jouleRows = new JArray();
            foreach (JouleCounter meter in Joules.Values.OrderBy(m => m.world).ThenBy(m => m.id).ThenBy(m => m.channel, StringComparer.Ordinal))
                if ((!world.HasValue || meter.world == world.Value) && IsVisible(meter.world, meter.x, meter.y)) jouleRows.Add(new JObject { ["world"] = meter.world,
                    ["deviceId"] = meter.id, ["x"] = meter.x, ["y"] = meter.y, ["prefab"] = meter.prefab,
                    ["channel"] = meter.channel, ["joulesSinceReset"] = meter.joules,
                    ["meaning"] = meter.channel == "generator_native_generation"
                        ? "native GenerateJoules input before generator storage capacity clamping"
                        : "native circuit allocation: requested joules minus unmet remainder, attributed to consumer" });
            var foodRows = new JArray();
            foreach (FoodCounter meter in Food.Values.OrderBy(m => m.world).ThenBy(m => m.dupeId).ThenBy(m => m.foodPrefab, StringComparer.Ordinal))
                if ((!world.HasValue || meter.world == world.Value) && IsVisible(meter.world, meter.x, meter.y)) foodRows.Add(new JObject { ["world"] = meter.world,
                    ["x"] = meter.x, ["y"] = meter.y, ["duplicantId"] = meter.dupeId, ["duplicant"] = meter.dupe,
                    ["foodPrefab"] = meter.foodPrefab, ["actualKcalSinceReset"] = meter.kcal });
            var sources = new JArray();
            foreach (JObject source in Sources.Values.OrderBy(s => (int)s["world"]).ThenBy(s => (int)s["buildingId"]))
                if ((!world.HasValue || (int)source["world"] == world.Value) && IsVisible((int)source["world"], (int)source["x"], (int)source["y"])) sources.Add((JObject)source.DeepClone());
            var refineryOutput = new JArray();
            foreach (RefineryOutputLedger.Row meter in RefineryOutputs.ReadRows(world))
            {
                if (!IsVisible(meter.World, meter.X, meter.Y)) continue;
                refineryOutput.Add(new JObject {
                    ["world"] = meter.World, ["buildingId"] = meter.BuildingId,
                    ["x"] = meter.X, ["y"] = meter.Y, ["prefab"] = meter.Prefab,
                    ["flow"] = "recipe_output", ["element"] = meter.Element,
                    ["actualSinceResetKg"] = meter.Kg,
                    ["source"] = "ComplexFabricator.SpawnOrderProduct actual returned product entity",
                    ["meaning"] = "actual PrimaryElement mass from completed MetalRefinery product entities"
                });
            }
            return new JObject {
                ["generation"] = generation, ["installed"] = installed,
                ["recipeOutputInstalled"] = refineryOutputInstalled,
                ["recipeOutputFaults"] = RefineryOutputs.Faults + (String.IsNullOrEmpty(refineryOutputInstallFault) ? 0 : 1),
                ["recipeOutputLastFault"] = RefineryOutputs.LastFault ?? refineryOutputInstallFault,
                ["recipeOutputCoverageComplete"] = refineryOutputInstalled && RefineryOutputs.CoverageComplete(world),
                ["recipeOutputCoverageMeaning"] = "false when the independent hook is unavailable, a product event failed, or a refinery product spawned while its source cell was not visible",
                ["recipeOutputMeaning"] = "recipeOutput counts completed MetalRefinery Steel/Iron entities only; an empty array is not proof of zero output when recipeOutputInstalled or recipeOutputCoverageComplete is false",
                ["foodCountersComplete"] = world.HasValue && FoodCountersComplete(world.Value),
                ["generationReason"] = generationReason,
                ["scope"] = "RAM since last ProductionMeter.Reset; reset on save/session change",
                ["meteringVisibility"] = "live converter, power and food events are counted only while their source cell is visible",
                ["actualCounters"] = counters, ["recipeOutput"] = refineryOutput,
                ["powerJoules"] = jouleRows, ["foodKcal"] = foodRows, ["sources"] = sources,
                ["limitations"] = "Counters are returned only for currently visible source cells. Unmapped virtual power consumers are omitted. Converter accumulator masses are actual simulation-tick inputs/outputs. Consumer power is delivered circuit allocation, not proof the appliance completed work; generator totals are pre-cap native generation. No historical data before installation."
            };
        }

        /// <summary>按 MOD 的区域边界输出可见格、地面实体、建筑存储与管道现存质量。</summary>
        private static JObject ReadRegion(JObject query)
        {
            int left = Int(query, "x", 0, Grid.WidthInCells - 1);
            int bottom = Int(query, "y", 0, Grid.HeightInCells - 1);
            int width = Int(query, "width", 1, Grid.WidthInCells - left, 1);
            int height = Int(query, "height", 1, Grid.HeightInCells - bottom, 1);
            if ((long)width * height > MaxRegionCells) throw new ArgumentException("Region exceeds 256 cells");
            int? onlyWorld = query["world"] == null ? (int?)null : Int(query, "world", 0, 254);
            var cells = new JArray();
            var ground = new JArray();
            var stored = new JArray();
            var pipes = new JArray();
            var power = new JArray();
            var seenObjects = new HashSet<int>();
            var seenItems = new HashSet<int>();
            var rails = new RailSnapshot();
            var kcal = new Dictionary<int, double>();
            int visible = 0;
            for (int y = bottom; y < bottom + height; y++)
            for (int x = left; x < left + width; x++)
            {
                int cell = Grid.XYToCell(x, y);
                if (!Grid.IsWorldValidCell(cell)) continue;
                int world = Grid.WorldIdx[cell];
                if (onlyWorld.HasValue && world != onlyWorld.Value) continue;
                bool isVisible = Grid.IsVisible(cell);
                var cellRow = new JObject { ["x"] = x, ["y"] = y, ["world"] = world, ["visible"] = isVisible };
                cells.Add(cellRow);
                if (!isVisible) continue;
                visible++;
                var element = Grid.Element[cell];
                cellRow["element"] = element.id.ToString();
                // 原生枚举的附加位会将普通氧气、水分别序列化为 5、6，统一输出物相。
                cellRow["state"] = element.IsGas ? "Gas" : element.IsLiquid ? "Liquid" : element.IsSolid ? "Solid" : "Vacuum";
                cellRow["massKg"] = Grid.Mass[cell];
                if (element.IsSolid) cellRow["unstable"] = Grid.Solid[cell] && element.IsUnstable;
                string support = Planning.SupportedBuilding(cell);
                if (support != null) cellRow["supportsBuilding"] = support;
                cellRow["temperatureK"] = Grid.Temperature[cell];
                for (int layer = 0; layer < (int)ObjectLayer.NumLayers; layer++)
                {
                    GameObject go = Grid.Objects[cell, layer];
                    if (go == null) continue;
                    KPrefabID prefab = go.GetComponent<KPrefabID>();
                    int id = prefab == null ? go.GetInstanceID() : prefab.InstanceID;
                    if (layer == (int)ObjectLayer.Pickupables)
                    {
                        // Grid.Objects 仅指出格内第一堆，须遍历同格链表，排除已进容器的物品。
                        for (var node = go.GetComponent<Pickupable>()?.objectLayerListItem; node != null; node = node.nextItem)
                        {
                            var item = node.gameObject;
                            var pickup = item == null ? null : item.GetComponent<Pickupable>();
                            if (BuriedMarkers.IsExposed(pickup, cell) && pickup.storage == null &&
                                !rails.CellOf(pickup).HasValue && seenItems.Add(item.GetInstanceID()))
                                AddItem(ground, item, world, x, y, "ground", kcal);
                        }
                        continue;
                    }
                    // 跨格设施以锚点归属区域，防止相邻区块重复计量同一建筑或漏计第二个储存组件。
                    var building = go.GetComponent<Building>();
                    if ((building == null ? Grid.PosToCell(go) : building.GetCell()) != cell || !seenObjects.Add(go.GetInstanceID())) continue;
                    foreach (Storage storage in go.GetComponents<Storage>())
                        foreach (GameObject item in storage.items)
                            if (item != null && seenItems.Add(item.GetInstanceID()))
                                AddItem(stored, item, world, x, y, building == null ? "carried" :
                                    go.GetComponent<SolidTransferArm>() != null ? "sweeper" : "building-storage", kcal);
                    EnergyConsumer consumer = go.GetComponent<EnergyConsumer>();
                    if (consumer != null) power.Add(new JObject { ["world"] = world, ["x"] = x, ["y"] = y,
                        ["buildingId"] = id, ["prefab"] = prefab == null ? go.name : prefab.PrefabTag.Name,
                        ["connected"] = consumer.IsConnected, ["powered"] = consumer.IsPowered,
                        ["wattsUsedNow"] = consumer.WattsUsed, ["wattsNeededNow"] = consumer.WattsNeededWhenActive,
                        ["baseWattageRating"] = consumer.BaseWattageRating, ["meaning"] = "instantaneous only; not cumulative energy" });
                }
                AddPipe(pipes, Game.Instance == null ? null : Game.Instance.gasConduitFlow, cell, x, y, world, "gas");
                AddPipe(pipes, Game.Instance == null ? null : Game.Instance.liquidConduitFlow, cell, x, y, world, "liquid");
            }
            var kcalRows = new JArray();
            foreach (var pair in kcal.OrderBy(p => p.Key)) kcalRows.Add(new JObject { ["world"] = pair.Key, ["kcal"] = pair.Value });
            return new JObject {
                ["generation"] = generation, ["scope"] = "visible area snapshot; not accessible inventory or flow",
                ["requested"] = new JObject { ["x"] = left, ["y"] = bottom, ["width"] = width, ["height"] = height },
                ["cells"] = cells, ["groundItems"] = ground, ["storedItems"] = stored, ["pipes"] = pipes, ["powerNow"] = power,
                ["foodKcalByWorld"] = kcalRows,
                ["coverage"] = new JObject { ["visibleCells"] = visible, ["requestedCells"] = width * height, ["partial"] = visible != width * height }
            };
        }

        private static void AddItem(JArray output, GameObject item, int world, int x, int y, string location, Dictionary<int, double> kcal)
        {
            if (item == null) return;
            PrimaryElement element = item.GetComponent<PrimaryElement>();
            Edible edible = item.GetComponent<Edible>();
            KPrefabID prefab = item.GetComponent<KPrefabID>();
            var row = new JObject {
                ["world"] = world, ["x"] = x, ["y"] = y, ["location"] = location,
                ["id"] = prefab == null ? item.GetInstanceID() : prefab.InstanceID,
                ["prefab"] = prefab == null ? item.name : prefab.PrefabTag.Name,
                ["element"] = element?.ElementID.ToString(),
                ["massKg"] = element == null ? 0f : element.Mass
            };
            if (edible != null)
            {
                float calories = edible.Calories / 1000f;
                row["kcal"] = calories;
                kcal[world] = (kcal.ContainsKey(world) ? kcal[world] : 0d) + calories;
            }
            output.Add(row);
        }

        private static void AddPipe(JArray output, ConduitFlow flow, int cell, int x, int y, int world, string type)
        {
            if (flow == null || !flow.HasConduit(cell)) return;
            var contents = flow.GetContents(cell);
            if (contents.mass <= 0f) return;
            output.Add(new JObject { ["world"] = world, ["x"] = x, ["y"] = y, ["type"] = type,
                ["element"] = contents.element.ToString(), ["massKg"] = contents.mass, ["temperatureK"] = contents.temperature });
        }

        private static int Int(JObject query, string key, int min, int max, int fallback = -1)
        {
            if (query[key] == null && fallback >= 0) return fallback;
            if (query[key] == null || query[key].Type != JTokenType.Integer) throw new ArgumentException("Missing integer " + key);
            int value = (int)query[key];
            if (value < min || value > max) throw new ArgumentOutOfRangeException(key);
            return value;
        }

        /// <summary>Independently installs one base-method hook for actual MetalRefinery recipe entities.</summary>
        private static void InstallRefineryOutput()
        {
            if (refineryOutputInstalled || refineryOutputInstallAttempted) return;
            refineryOutputInstallAttempted = true;
            Harmony owner = new Harmony(RefineryHarmonyId);
            try
            {
                Type fabricator = AccessTools.TypeByName("ComplexFabricator");
                Type recipe = AccessTools.TypeByName("ComplexRecipe");
                MethodInfo spawn = fabricator == null || recipe == null ? null :
                    AccessTools.Method(fabricator, "SpawnOrderProduct", new[] { recipe });
                if (spawn == null) throw new MissingMethodException("ComplexFabricator.SpawnOrderProduct(ComplexRecipe) is unavailable");
                owner.Patch(spawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(ProductionMeter), nameof(RefineryProductPostfix))));
                refineryOutputInstalled = true;
            }
            catch (Exception error)
            {
                try { owner.UnpatchAll(RefineryHarmonyId); } catch { }
                refineryOutputInstallFault = "Refinery output hook unavailable: " + error.Message;
                Debug.LogWarning("[Lila.OniMcp] Refinery product metering unavailable: " + error.Message);
            }
        }

        /// <summary>Counts only actual product entities returned from the single base spawn path.</summary>
        private static void RefineryProductPostfix(object __instance, object __0, object __result)
        {
            int world = -1;
            try
            {
                Component component = __instance as Component;
                if (component == null) return;
                if (component.GetComponent<LiquidCooledRefinery>() == null) return;
                KPrefabID buildingPrefab = component.GetComponent<KPrefabID>();
                if (buildingPrefab == null)
                {
                    RefineryOutputs.Fault(-1, "LiquidCooledRefinery has no KPrefabID");
                    return;
                }
                string prefabName = buildingPrefab.PrefabTag.Name;
                if (!String.Equals(prefabName, "MetalRefinery", StringComparison.Ordinal)) return;
                int cell = Grid.PosToCell(component.transform.position);
                if (!Grid.IsWorldValidCell(cell))
                {
                    RefineryOutputs.Fault(-1, "MetalRefinery source cell is invalid after product spawn");
                    return;
                }
                world = Grid.WorldIdx[cell];
                int x, y;
                Grid.CellToXY(cell, out x, out y);
                int buildingId = buildingPrefab.InstanceID;
                ComplexRecipe completedRecipe = __0 as ComplexRecipe;
                if (completedRecipe == null || completedRecipe.results == null)
                {
                    RefineryOutputs.Fault(world, "MetalRefinery completed recipe is unavailable");
                    return;
                }
                var expected = new HashSet<string>(StringComparer.Ordinal);
                foreach (ComplexRecipe.RecipeElement result in completedRecipe.results)
                {
                    string name = result == null || result.material == null ? null : result.material.Name;
                    if (name == "Steel" || name == "Iron") expected.Add(name);
                }
                if (expected.Count == 0) return;
                List<GameObject> products = __result as List<GameObject>;
                if (products == null)
                {
                    RefineryOutputs.Fault(world, "MetalRefinery returned no product entity list for a Steel/Iron recipe");
                    return;
                }
                var observed = new HashSet<string>(StringComparer.Ordinal);
                var seen = new HashSet<int>();
                bool visible = IsVisible(world, x, y);
                foreach (GameObject product in products)
                {
                    if (product == null || !seen.Add(product.GetInstanceID())) continue;
                    PrimaryElement primary = product.GetComponent<PrimaryElement>();
                    KPrefabID productPrefab = product.GetComponent<KPrefabID>();
                    string prefabProduct = productPrefab == null ? null : productPrefab.PrefabTag.Name;
                    string element = primary == null || primary.Element == null ? prefabProduct : primary.Element.id.ToString();
                    if (element != "Steel" && element != "Iron") continue;
                    if (primary == null)
                    {
                        RefineryOutputs.Fault(world, "MetalRefinery Steel/Iron product entity has no PrimaryElement");
                        continue;
                    }
                    observed.Add(element);
                    RefineryOutputs.Record(world, buildingId, x, y, prefabName, element, primary.Mass, visible);
                }
                foreach (string element in expected)
                    if (!observed.Contains(element))
                        RefineryOutputs.Fault(world, "Completed MetalRefinery recipe did not return its " + element + " product entity");
            }
            catch (Exception error)
            {
                RefineryOutputs.Fault(world, "MetalRefinery product accounting fault: " + error.Message);
            }
        }

        private static void ConverterSpawnPostfix(object __instance)
        {
            try { RegisterConverter(__instance); } catch (Exception error) { Debug.LogWarning("[Lila.OniMcp] Converter meter registration skipped: " + error.Message); }
        }

        private static void ConverterCleanupPrefix(object __instance)
        {
            try
            {
                int id = BuildingId(__instance);
                List<MeterHandle> handles;
                if (OwnerHandles.TryGetValue(id, out handles))
                {
                    foreach (MeterHandle handle in handles) Handles.Remove(handle);
                    OwnerHandles.Remove(id);
                }
                Sources.Remove(id);
            }
            catch { }
        }

        private static void BreatherSpawnPostfix(object __instance)
        {
            try
            {
                MeterHandle handle = ((OxygenBreather)__instance).O2Accumulator;
                KPrefabID prefab = ((Component)__instance).GetComponent<KPrefabID>();
                int id = prefab == null ? ((Component)__instance).gameObject.GetInstanceID() : prefab.InstanceID;
                int cell = Grid.PosToCell(((Component)__instance).transform.position);
                int world = Grid.IsWorldValidCell(cell) ? Grid.WorldIdx[cell] : -1;
                var binding = new Binding { id = id, world = world, prefab = prefab == null ? "OxygenBreather" : prefab.PrefabTag.Name,
                    moving = (Component)__instance, duplicant = ((Component)__instance).GetComponent<MinionIdentity>() != null,
                    flow = "actual_breathing_consumption", element = "Oxygen", configuredRate = Convert.ToSingle(ReadProperty(__instance, "ConsumptionRate") ?? 0f) };
                Grid.CellToXY(cell, out binding.x, out binding.y);
                AddHandle(handle, binding);
                Sources[id] = new JObject { ["world"] = world, ["buildingId"] = id, ["prefab"] = binding.prefab,
                    ["x"] = binding.x, ["y"] = binding.y, ["duplicant"] = binding.duplicant,
                    ["source"] = "OxygenBreather.O2Accumulator", ["configuredRateKgPerSecond"] = binding.configuredRate,
                    ["rateMeaning"] = "configured per-breather rate; actual accumulator counted separately" };
            }
            catch { }
        }

        private static void BreatherCleanupPrefix(object __instance)
        {
            try
            {
                int id = BuildingId(__instance);
                List<MeterHandle> handles;
                if (OwnerHandles.TryGetValue(id, out handles))
                {
                    foreach (MeterHandle handle in handles) Handles.Remove(handle);
                    OwnerHandles.Remove(id);
                }
                Sources.Remove(id);
            }
            catch { }
        }

        private static void RegisterConverter(object converter)
        {
            int id = BuildingId(converter);
            Component component = converter as Component;
            int cell = Grid.PosToCell(component.transform.position);
            if (!Grid.IsWorldValidCell(cell)) return;
            int world = Grid.WorldIdx[cell];
            int x, y;
            Grid.CellToXY(cell, out x, out y);
            KPrefabID prefab = component.GetComponent<KPrefabID>();
            string name = prefab == null ? component.gameObject.name : prefab.PrefabTag.Name;
            var source = new JObject { ["world"] = world, ["buildingId"] = id, ["x"] = x, ["y"] = y, ["prefab"] = name, ["source"] = "ElementConverter" };
            RegisterArray(converter, "consumedElements", "Accumulator", "Tag", "MassConsumptionRate", "actual_input", id, world, x, y, name, source);
            RegisterArray(converter, "outputElements", "accumulator", "elementHash", "massGenerationRate", "actual_output", id, world, x, y, name, source);
            Sources[id] = source;
        }

        private static void RegisterArray(object owner, string arrayName, string handleField, string elementField, string rateField, string flow, int id, int world, int x, int y, string prefab, JObject source)
        {
            Array values = ReadField(owner, arrayName) as Array;
            if (values == null) return;
            foreach (object value in values)
            {
                MeterHandle handle = (MeterHandle)ReadField(value, handleField);
                object element = ReadField(value, elementField);
                bool active = Convert.ToBoolean(ReadField(value, "IsActive") ?? true);
                float rate = Convert.ToSingle(ReadField(value, rateField) ?? 0f);
                string elementName = element == null ? "unknown" : element.ToString();
                var binding = new Binding { id = id, world = world, x = x, y = y, prefab = prefab, flow = flow + (active ? "" : "_inactive"), element = elementName, configuredRate = rate };
                AddHandle(handle, binding);
                source["configured_" + flow + "_" + elementName] = rate;
            }
        }

        private static void AddHandle(MeterHandle handle, Binding binding)
        {
            if (!handle.IsValid()) return;
            Handles[handle] = binding;
            List<MeterHandle> list;
            if (!OwnerHandles.TryGetValue(binding.id, out list)) OwnerHandles[binding.id] = list = new List<MeterHandle>();
            list.Add(handle);
        }

        private static void AccumulatePostfix(MeterHandle __0, float __1)
        {
            try
            {
                Binding binding;
                if (!Handles.TryGetValue(__0, out binding)) return;
                if (binding.moving != null)
                {
                    int cell = Grid.PosToCell(binding.moving.transform.position);
                    if (!Grid.IsWorldValidCell(cell)) return;
                    binding.world = Grid.WorldIdx[cell];
                    Grid.CellToXY(cell, out binding.x, out binding.y);
                }
                if (!IsVisible(binding.world, binding.x, binding.y)) return;
                string key = binding.world + "|" + binding.id + "|" + binding.flow + "|" + binding.element;
                Counter counter;
                if (!Totals.TryGetValue(key, out counter)) Totals[key] = counter = new Counter {
                    binding = new Binding { id = binding.id, world = binding.world, prefab = binding.prefab,
                        flow = binding.flow, element = binding.element, duplicant = binding.duplicant, configuredRate = binding.configuredRate }
                };
                counter.binding.x = binding.x;
                counter.binding.y = binding.y;
                if (!float.IsNaN(__1) && !float.IsInfinity(__1) && __1 > 0f) counter.kg += __1;
            }
            catch { }
        }

        /// <summary>两种原生供电方法都在返回前把第一个参数改写成未满足的需求，须提前保存原请求。</summary>
        private static void RequestPrefix(float __0, out float __state) => __state = __0;

        private static void GeneratorSupplyPostfix(float __state, object __2, float __result)
        {
            try { RecordPower(__2, "from_generator", __state - __result); } catch { }
        }

        private static void StoredSupplyPostfix(float __state, object __2, float __result)
        {
            try { RecordPower(__2, "from_battery_or_transformer", __state - __result); } catch { }
        }

        private static void GenerationPostfix(Generator __instance, float __0, bool __1)
        {
            try { RecordPower(__instance, "generator_native_generation", __0); } catch { }
        }

        private static void RecordPower(object target, string channel, double joules)
        {
            if (double.IsNaN(joules) || double.IsInfinity(joules) || joules <= 0d) return;
            PowerTarget info;
            if (target == null || !PowerTargets.TryGetValue(target, out info) || !IsVisible(info.world, info.x, info.y)) return;
            string key = info.id + "|" + channel;
            JouleCounter meter;
            if (!Joules.TryGetValue(key, out meter)) Joules[key] = meter = new JouleCounter {
                id = info.id, world = info.world, x = info.x, y = info.y, prefab = info.prefab, channel = channel
            };
            meter.joules += joules;
        }

        private static void PowerTargetSpawnPostfix(object __instance)
        {
            try
            {
                Component component = __instance as Component;
                if (component == null) return;
                int cell = Grid.PosToCell(component.transform.position);
                if (!Grid.IsWorldValidCell(cell)) return;
                KPrefabID prefab = component.GetComponent<KPrefabID>();
                int x, y;
                Grid.CellToXY(cell, out x, out y);
                PowerTargets[__instance] = new PowerTarget {
                    id = prefab == null ? component.gameObject.GetInstanceID() : prefab.InstanceID,
                    world = Grid.WorldIdx[cell], x = x, y = y,
                    prefab = prefab == null ? component.gameObject.name : prefab.PrefabTag.Name
                };
            }
            catch { }
        }

        private static void PowerTargetCleanupPrefix(object __instance) { try { PowerTargets.Remove(__instance); } catch { } }

        private static void FoodConsumePrefix(object __instance, object __0, out float __state)
        {
            __state = Convert.ToSingle(ReadField(__instance, "caloriesConsumed") ?? 0f);
        }

        private static void FoodConsumePostfix(object __instance, object __0, float __state)
        {
            try
            {
                float after = Convert.ToSingle(ReadField(__instance, "caloriesConsumed") ?? __state);
                float kcal = (after - __state) / 1000f;
                if (kcal <= 0f || float.IsNaN(kcal) || float.IsInfinity(kcal)) return;
                Component worker = __0 as Component;
                Component edible = __instance as Component;
                if (worker == null || edible == null) { foodCoverageUnknownWorld = true; return; }
                KPrefabID dupePrefab = worker.GetComponent<KPrefabID>();
                KPrefabID foodPrefab = edible.GetComponent<KPrefabID>();
                int cell = Grid.PosToCell(worker.transform.position);
                if (!Grid.IsWorldValidCell(cell)) { foodCoverageUnknownWorld = true; return; }
                int world = Grid.WorldIdx[cell];
                if (!Grid.IsVisible(cell)) { FoodCoverageIncompleteWorlds.Add(world); return; }
                if (dupePrefab == null || foodPrefab == null) { FoodCoverageIncompleteWorlds.Add(world); return; }
                int dupeId = dupePrefab.InstanceID;
                int dx, dy;
                Grid.CellToXY(cell, out dx, out dy);
                string foodName = foodPrefab.PrefabTag.Name;
                if (string.IsNullOrEmpty(foodName)) { FoodCoverageIncompleteWorlds.Add(world); return; }
                string key = world + "|" + dupeId + "|" + foodName;
                FoodCounter meter;
                if (!Food.TryGetValue(key, out meter)) Food[key] = meter = new FoodCounter {
                    world = world, x = dx, y = dy, dupeId = dupeId,
                    dupe = dupePrefab == null ? worker.gameObject.name : dupePrefab.GetProperName(),
                    food = foodName, foodPrefab = foodName
                };
                meter.x = dx;
                meter.y = dy;
                meter.foodPrefab = foodName;
                meter.kcal += kcal;
            }
            catch { foodCoverageUnknownWorld = true; }
        }

        /// <summary>Confirms visible, gap-free food-event coverage for one explicitly queried world.</summary>
        private static bool FoodCountersComplete(int world)
        {
            try
            {
                if (!installed || foodCoverageUnknownWorld || FoodCoverageIncompleteWorlds.Contains(world)) return false;
                foreach (FoodCounter meter in Food.Values)
                    if (meter.world == world && !IsVisible(meter.world, meter.x, meter.y)) return false;
                foreach (MinionIdentity identity in Components.LiveMinionIdentities)
                {
                    if (identity == null) return false;
                    int cell = Grid.PosToCell(identity);
                    if (!Grid.IsWorldValidCell(cell)) return false;
                    if (Grid.WorldIdx[cell] == world && !Grid.IsVisible(cell)) return false;
                }
                return true;
            }
            catch { return false; }
        }

        private static int BuildingId(object component)
        {
            Component value = component as Component;
            KPrefabID prefab = value == null ? null : value.GetComponent<KPrefabID>();
            return prefab == null ? (value == null ? 0 : value.gameObject.GetInstanceID()) : prefab.InstanceID;
        }

        private static bool IsVisible(int world, int x, int y)
        {
            if (x < 0 || y < 0 || x >= Grid.WidthInCells || y >= Grid.HeightInCells) return false;
            int cell = Grid.XYToCell(x, y);
            return Grid.IsWorldValidCell(cell) && Grid.WorldIdx[cell] == world && Grid.IsVisible(cell);
        }

        private static object ReadField(object target, string name)
        {
            if (target == null) return null;
            FieldInfo field = AccessTools.Field(target.GetType(), name);
            return field == null ? null : field.GetValue(target);
        }

        private static object ReadProperty(object target, string name)
        {
            if (target == null) return null;
            PropertyInfo property = AccessTools.Property(target.GetType(), name);
            return property == null ? null : property.GetValue(target, null);
        }
    }
}
