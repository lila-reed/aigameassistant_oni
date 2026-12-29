using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;

using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>按地图坐标查询游戏原生房间判定和建筑运行状态。</summary>
    internal static class RoomAnalysis
    {
        /// <summary>查询指定世界坐标的房间、面积与房间加成判定。</summary>
        public static JObject Room(JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args, "group", "world", "x", "y");
            int worldId = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells-1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells-1);
            WorldContainer world = ClusterManager.Instance == null ? null : ClusterManager.Instance.GetWorld(worldId);
            if (world == null) throw new ArgumentException("未知世界编号: " + worldId);
            if (ClusterManager.Instance.activeWorld != world)
                throw new InvalidOperationException("房间探测器只缓存当前活动世界的房间，请切换到目标世界后查询");
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != worldId || !Grid.IsVisible(cell)) throw new ArgumentOutOfRangeException("x/y", "坐标超出地图范围");
            RoomProber prober = Game.Instance == null ? null : Game.Instance.roomProber;
            CavityInfo cavity = prober == null ? null : prober.GetCavityForCell(cell);
            if (cavity == null) return new JObject { ["group"] = "room", ["world"] = worldId, ["x"] = x, ["y"] = y, ["found"] = false, ["roomType"] = "无房间", ["area"] = 0 };
            Room room = cavity.room;
            RoomType type = room == null ? null : room.roomType;
            var result = new JObject { ["group"] = "room", ["world"] = worldId, ["x"] = x, ["y"] = y,
                ["found"] = true, ["roomType"] = type == null ? "中性房间" : type.Name,
                ["roomTypeId"] = type == null ? "" : type.Id, ["area"] = cavity.NumCells,
                ["minX"] = cavity.minX, ["minY"] = cavity.minY, ["maxX"] = cavity.maxX, ["maxY"] = cavity.maxY,
                ["buildingCount"] = cavity.buildings.Count, ["plantCount"] = cavity.plants.Count,
                ["creatureCount"] = cavity.creatures.Count, ["effects"] = new JArray() };
            if (type != null)
            {
                result["roomEffect"] = type.Name;
                result["roomEffectDescription"] = type.description ?? "";
                result["roomBonus"] = type.effect ?? "";
                result["effects"] = new JArray(type.effects ?? new string[0]);
            }
            return result;
        }

        /// <summary>读取格子上的已建建筑及组件提供的真实工作、库存和电力数据。</summary>
        public static JObject Machine(JObject args)
        {
            if (args == null) throw new ArgumentNullException(nameof(args));
            McpInput.Only(args, "group", "world", "x", "y", "layer");
            int worldId = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells-1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells-1);
            WorldContainer world = ClusterManager.Instance == null ? null : ClusterManager.Instance.GetWorld(worldId);
            if (world == null) throw new ArgumentException("未知世界编号: " + worldId);
            if (ClusterManager.Instance.activeWorld != world) throw new InvalidOperationException("建筑查询仅支持当前活动世界");
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != worldId || !Grid.IsVisible(cell)) throw new ArgumentOutOfRangeException("x/y", "坐标超出地图范围");
            GameObject building = Grid.Objects[cell, (int)ObjectLayer.Building];
            GameObject attachable = Grid.Objects[cell, (int)ObjectLayer.AttachableBuilding];
            GameObject foundation = Grid.Objects[cell, (int)ObjectLayer.FoundationTile];
            GameObject go = SelectMachineTarget(building, IsComplete(building), attachable, IsComplete(attachable),
                foundation, IsComplete(foundation));
            if (args["layer"] != null)
            {
                string layer = McpInput.Text(args, "layer");
                if (layer == "LogicGate") go = Grid.Objects[cell, (int)ObjectLayer.LogicGate];
                else if (layer == "Building") go = building;
                else if (layer == "AttachableBuilding") go = attachable;
                else if (layer == "FoundationTile") go = foundation;
                else throw new ArgumentException("machine 支持 Building、AttachableBuilding、FoundationTile 或 LogicGate");
                if (!IsComplete(go)) go = null;
            }
            if (go == null) return new JObject { ["group"] = "machine", ["world"] = worldId, ["x"] = x, ["y"] = y, ["found"] = false, ["working"] = false, ["alerts"] = new JArray("该坐标没有已建成的建筑") };
            var output = new JObject { ["group"] = "machine", ["world"] = worldId, ["x"] = x, ["y"] = y, ["found"] = true,
                ["name"] = go.GetProperName(), ["prefabId"] = go.GetComponent<KPrefabID>() == null ? "" : go.GetComponent<KPrefabID>().PrefabID().Name,
                ["working"] = false, ["alerts"] = new JArray(), ["inventory"] = new JArray() };
            Operational operational = go.GetComponent<Operational>();
            if (operational != null)
            {
                output["operational"] = operational.IsOperational;
                output["active"] = operational.IsActive;
                output["working"] = operational.IsOperational && operational.IsActive;
                if (!operational.IsOperational) ((JArray)output["alerts"]).Add("建筑当前不可运行（可能缺电、缺料或被禁用）");
            }
            AddComponentFields(go, output);
            RemoteWorkReport.Add(go, worldId, (JObject)output["details"]);
            var maker = go.GetComponent<IceMachine>();
            if (maker != null)
            {
                // 加工仓中已经变成冰或雪的物件仍可能未到出仓温度。按仓位标记，不能按物种猜测。
                var info = new JObject
                {
                    ["iceProduct"] = maker.GetSelectedOption().Name,
                    ["iceProducts"] = new JArray(DeviceSettings.IceProducts()),
                    ["targetK"] = maker.targetTemperature,
                    ["removalKDTUPerSecond"] = maker.heatRemovalRate
                };
                if (maker.waterStorage != null)
                {
                    info["processingCapacityKg"] = maker.waterStorage.capacityKg;
                    info["processingKg"] = maker.waterStorage.MassStored();
                }
                if (maker.iceStorage != null)
                {
                    info["outputCapacityKg"] = maker.iceStorage.capacityKg;
                    info["outputKg"] = maker.iceStorage.MassStored();
                    info["outputFull"] = maker.iceStorage.IsFull();
                }
                output["details"]["iceMaker"] = info;
            }
            foreach (Storage storage in go.GetComponents<Storage>())
                foreach (GameObject item in storage.items)
                {
                    PrimaryElement pe = item == null ? null : item.GetComponent<PrimaryElement>();
                    if (pe == null) continue;
                    var row = new JObject { ["element"] = pe.Element.id.ToString(), ["prefab"] = item.PrefabID().Name, ["massKg"] = pe.Mass, ["temperatureK"] = pe.Temperature, ["diseaseCount"] = pe.DiseaseCount };
                    if (maker != null)
                    {
                        if (storage == maker.waterStorage) row["iceStage"] = "processing";
                        else if (storage == maker.iceStorage) row["iceStage"] = "output";
                    }
                    ((JArray)output["inventory"]).Add(row);
                }
            return output;
        }

        /// <summary>保留实际 Building 优先级，再识别已建成的附着建筑，最后兼容 FoundationTile。</summary>
        internal static T SelectMachineTarget<T>(T building, bool buildingComplete, T attachable, bool attachableComplete,
            T foundation, bool foundationComplete) where T : class
        {
            if (building != null && buildingComplete) return building;
            if (attachable != null && attachableComplete) return attachable;
            if (foundation != null && foundationComplete) return foundation;
            return null;
        }

        private static bool IsComplete(GameObject gameObject)
        {
            return gameObject != null && gameObject.GetComponent<BuildingComplete>() != null;
        }

        // 端口取自当前设备，线网另读。两只并线的压力探头可以同时显示一绿一红。
        private static void AddLogicPorts(GameObject go, JObject fields)
        {
            var building = go.GetComponent<Building>();
            if (building == null || building.Def == null) return;
            int origin = building.GetCell();
            if (!Grid.IsValidCell(origin) || !Grid.IsWorldValidCell(origin) || !Grid.IsVisible(origin)) return;
            var native = go.GetComponent<LogicPorts>();
            var result = new JArray();
            void Read(CellOffset offset, string direction, LogicPorts.Port? port)
            {
                var relative = BuildOrientation.Rotate(offset, building.Orientation);
                int x = origin % Grid.WidthInCells + relative.x;
                int y = origin / Grid.WidthInCells + relative.y;
                if (x < 0 || x >= Grid.WidthInCells || y < 0 || y >= Grid.HeightInCells) return;
                int cell = Grid.XYToCell(x, y);
                if (!Grid.IsWorldValidCell(cell) || Grid.WorldIdx[cell] != Grid.WorldIdx[origin] || !Grid.IsVisible(cell)) return;
                var wire = ReplayGame.ReadLogic(cell);
                int? value = null;
                if (port.HasValue && native != null && wire.HasValue && wire.Value.initialized)
                    value = direction == "input" ? native.GetInputValue(port.Value.id) : native.GetOutputValue(port.Value.id);
                result.Add(LogicPipeSnapshot.Port(direction, x, y, wire, value, LogicCircuitNetwork.UNINITIALIZED_LOGIC_STATE));
            }

            if (native != null)
            {
                foreach (var port in native.inputPortInfo ?? Array.Empty<LogicPorts.Port>()) Read(port.cellOffset, "input", port);
                foreach (var port in native.outputPortInfo ?? Array.Empty<LogicPorts.Port>()) Read(port.cellOffset, "output", port);
            }
            else if (go.GetComponent<LogicGateBase>() is LogicGateBase gate)
            {
                var offsets = BuildOrientation.GateOffsets(gate.inputPortOffsets, gate.outputPortOffsets,
                    gate.controlPortOffsets, gate.RequiresControlInputs, out bool reliable);
                if (!reliable) return;
                foreach (var offset in offsets[0]) Read(offset, "input", null);
                foreach (var offset in offsets[1]) Read(offset, "output", null);
                foreach (var offset in offsets[2]) Read(offset, "control", null);
            }
            if (result.Count > 0) fields["logicPorts"] = result;
        }

        /// <summary>使用原生相通区域压力检查。私有属性在其他版本可能不存在，未知不当作过压。</summary>
        private static readonly PropertyInfo PressureCheck = typeof(Electrolyzer).GetProperty(
            "RoomForPressure", BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);

        // 计时器配置以秒保存。计量阀的面板示数能复位，过阀的实际质量另查 conduit_meter。
        private static void AddTimerFields(GameObject go, JObject fields)
        {
            var timer = go.GetComponent<LogicTimerSensor>();
            if (timer != null)
            {
                var details = TimerFields(timer.IsSwitchedOn, timer.onDuration, timer.offDuration,
                    timer.timeElapsedInCurrentState, timer.displayCyclesMode);
                TimerObserver.Attach(details, timer);
                fields["timer"] = details;
            }
            var valve = go.GetComponent<LimitValve>();
            if (valve != null)
            {
                var prefab = go.GetComponent<KPrefabID>();
                fields["meterValve"] = new JObject {
                    ["buildingId"] = prefab == null ? (int?)null : prefab.InstanceID,
                    ["conduit"] = valve.conduitType.ToString().ToLowerInvariant(),
                    ["limit"] = DeviceSettings.SensorMean(valve.Limit, true),
                    ["amount"] = DeviceSettings.SensorMean(valve.Amount, true),
                    ["remaining"] = DeviceSettings.SensorMean(valve.RemainingCapacity, true),
                    ["displayUnits"] = valve.displayUnitsInsteadOfMass
                };
                var meter = (JObject)fields["meterValve"];
                if (valve.conduitType == ConduitType.Solid)
                {
                    var incoming = IncomingSolid(go.GetComponent<Building>(), valve.RemainingCapacity);
                    if (incoming != null) meter["inputIfOperational"] = incoming;
                }
                TimerObserver.Attach(meter, valve);
            }
        }

        // 固体阀的面板固定用单位显示。原生放行先看输入货物自己的 DisplayAsUnits 标签。
        // 仅提供当前包在可运行时的限额试算。没有货物时不推测下一包，不调用任何转移方法。
        private static JObject IncomingSolid(Building building, float remaining)
        {
            var flow = Game.Instance == null ? null : Game.Instance.solidConduitFlow;
            if (building == null || building.Def == null || flow == null) return null;
            int origin = building.GetCell();
            if (!Grid.IsValidCell(origin) || !Grid.IsWorldValidCell(origin) || !Grid.IsVisible(origin)) return null;
            int cell = building.GetUtilityInputCell();
            if (RailMeter.FindRail(flow, Grid.WorldIdx[origin], cell) == null) return null;
            var handle = flow.GetContents(cell).pickupableHandle;
            if (!handle.IsValid()) return null;
            var item = flow.GetPickupable(handle);
            if (item == null || item.storage != null) return null;
            var id = item.GetComponent<KPrefabID>();
            var material = item.GetComponent<PrimaryElement>();
            if (id == null || material == null || material.Element == null) return null;

            var info = MeterLoad.Describe(id.PrefabTag.Name, id.InstanceID, material.Mass, material.MassPerUnit,
                material.Units, GameTags.DisplayAsUnits.Contains(id.PrefabTag), remaining);
            if (info == null) return null;
            info["x"] = cell % Grid.WidthInCells;
            info["y"] = cell / Grid.WidthInCells;
            return info;
        }

        internal static JObject TimerFields(bool green, float on, float off, float elapsed, bool cycles) =>
            new JObject {
                ["outputGreen"] = green,
                ["greenSeconds"] = DeviceSettings.SensorMean(on, true),
                ["redSeconds"] = DeviceSettings.SensorMean(off, true),
                ["elapsedSeconds"] = DeviceSettings.SensorMean(elapsed, true),
                ["displayCycles"] = cycles
            };

        private static readonly FieldInfo SteamInlets = typeof(SteamTurbine).GetField("srcCells",
            BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public);

        internal static bool SteamFullyVisible(SteamTurbine turbine)
        {
            int[] cells = SteamInlets?.GetValue(turbine) as int[];
            int anchor = Grid.PosToCell(turbine);
            if (cells == null || cells.Length == 0 || !Grid.IsValidCell(anchor) ||
                !Grid.IsWorldValidCell(anchor) || !Grid.IsVisible(anchor)) return false;
            // 每台每秒检查多次，五个进气口直接比较，避免按发电次数分配集合。
            for (int i = 0; i < cells.Length; i++)
            {
                int c = cells[i];
                if (!Grid.IsValidCell(c) || !Grid.IsWorldValidCell(c) ||
                    !Grid.IsVisible(c) || Grid.WorldIdx[c] != Grid.WorldIdx[anchor]) return false;
                for (int j = 0; j < i; j++) if (cells[j] == c) return false;
            }
            return true;
        }

        private static JToken SteamWatts(Func<float> read)
        {
            try { return SteamSample.Watts(read()); }
            catch (Exception) { return JValue.CreateNull(); }
        }

        private static JObject ReadSteam(SteamTurbine turbine, PrimaryElement element)
        {
            int[] cells = SteamInlets?.GetValue(turbine) as int[];
            int anchor = Grid.PosToCell(turbine);
            bool Visible(int c) => Grid.IsValidCell(c) && Grid.IsWorldValidCell(c) && Grid.IsVisible(c) &&
                Grid.IsValidCell(anchor) && Grid.WorldIdx[c] == Grid.WorldIdx[anchor];
            var result = SteamIntake.Read(cells, Grid.WidthInCells, turbine.requiredMass, turbine.minActiveTemperature,
                element?.Temperature, turbine.maxBuildingTemperature, Visible, c => Grid.Element[c].id == turbine.srcElem,
                c => Grid.Mass[c], c => Grid.Temperature[c]);
            result["sourceElement"] = turbine.srcElem.ToString();
            result["outputTemperatureK"] = turbine.outputElementTemperature;
            if (!(bool)result["partial"])
            {
                result["blockedInputs"] = turbine.BlockedInputs;
                result["ratedW"] = SteamWatts(() => turbine.WattageRating);
                result["currentAverageW"] = SteamWatts(() => turbine.CurrentWattage);
                result["observation"] = SteamMeter.Read(turbine);
            }
            return result;
        }

        /// <summary>记录可见建筑的即时运行条件。出气口可用不等于已经排出气体，仍须核对累计量。</summary>
        private static void AddOperatingConditions(GameObject go, JObject fields)
        {
            var operational = go.GetComponent<Operational>();
            if (operational != null && operational.Flags != null)
                fields["falseFlags"] = new JArray(operational.Flags.Where(v => !v.Value)
                    .Select(v => v.Key.Name).OrderBy(name => name, StringComparer.Ordinal));
            var element = go.GetComponent<PrimaryElement>();
            if (element != null) fields["buildingTemperatureK"] = element.Temperature;
            var thermal = go.GetComponent<Overheatable>();
            if (thermal != null) fields["overheatTemperatureK"] = thermal.OverheatTemperature;
            var hp = go.GetComponent<BuildingHP>();
            if (hp != null)
            {
                fields["hitPoints"] = hp.HitPoints;
                fields["maxHitPoints"] = hp.MaxHitPoints;
            }
            var structure = go.GetComponent<Structure>();
            var building = go.GetComponent<Building>();
            var flood = go.GetComponent<Floodable>();
            if (flood != null && building != null)
            {
                int origin = Grid.PosToCell(building);
                bool VisibleLiquid(int c) => Grid.IsValidCell(c) && Grid.IsWorldValidCell(c) && Grid.IsVisible(c) &&
                    Grid.IsValidCell(origin) && Grid.WorldIdx[c] == Grid.WorldIdx[origin];
                fields["flooding"] = MachineObstruction.Flooding(VisibleLiquid(origin) ? building.PlacementCells : null,
                    flood.IsFlooded, Grid.WidthInCells, VisibleLiquid, c => Grid.Element[c].IsLiquid,
                    c => Grid.IsSubstantialLiquid(c, MachineObstruction.FloodFraction),
                    c => Grid.Element[c].id.ToString(), c => Grid.Mass[c],
                    c => Grid.Element[c].defaultValues.mass, c => Grid.Temperature[c]);
            }
            if (structure != null && building != null)
            {
                // U60 Structure.IsBuildingEntombed 用放置格内的固态元素，排除地基。太阳能板自带的实心底座不算浮土。
                int origin = Grid.PosToCell(building);
                bool Visible(int c) => Grid.IsValidCell(c) && Grid.IsWorldValidCell(c) && Grid.IsVisible(c) &&
                    Grid.IsValidCell(origin) && Grid.WorldIdx[c] == Grid.WorldIdx[origin];
                fields["entombment"] = MachineObstruction.Project(Visible(origin) ? building.PlacementCells : null,
                    structure.IsEntombed(), Grid.WidthInCells, Visible,
                    c => MachineObstruction.Blocks(Grid.Element[c].IsSolid, Grid.Foundation[c]), c => Grid.Element[c].id.ToString(),
                    c => Grid.Mass[c], c => Grid.Temperature[c]);
            }
            var turbine = go.GetComponent<SteamTurbine>();
            if (turbine != null) fields["steamTurbine"] = ReadSteam(turbine, element);
            var refinery = go.GetComponent<LiquidCooledRefinery>();
            if (refinery != null) fields["refinery"] = RefinerySnapshot.Read(refinery);

            var electrolyzer = go.GetComponent<Electrolyzer>();
            if (electrolyzer != null)
            {
                fields["maxPressureMassKg"] = electrolyzer.maxMass;
                fields["roomForPressure"] = JValue.CreateNull();
                if (PressureCheck != null && PressureCheck.PropertyType == typeof(bool))
                {
                    try { fields["roomForPressure"] = (bool)PressureCheck.GetValue(electrolyzer, null); }
                    catch (TargetInvocationException) { fields["pressureCheckUnavailable"] = true; }
                    catch (MemberAccessException) { fields["pressureCheckUnavailable"] = true; }
                }
            }
            var vent = go.GetComponent<Vent>();
            if (vent != null)
            {
                fields["ventConnected"] = vent.IsConnected();
                fields["ventState"] = vent.GetEndPointState().ToString();
                fields["ventBlocked"] = vent.IsBlocked;
                fields["ventOverpressureMassKg"] = vent.overpressureMass;
            }
        }

        /// <summary>孵化器的指定品种、取蛋请求和实际占用分开读。幼体也能占用，不以进度条代替实物。</summary>
        private static JObject ReadIncubator(EggIncubator unit)
        {
            var occupant = unit.Occupant;
            var detail = new JObject
            {
                ["selectedEgg"] = unit.requestedEntityTag.IsValid ? unit.requestedEntityTag.Name : null,
                ["ordered"] = unit.GetActiveRequest != null,
                ["autoReplace"] = unit.autoReplaceEntity,
                ["occupied"] = occupant != null
            };
            if (occupant == null) return detail;
            var prefab = occupant.GetComponent<KPrefabID>();
            bool isEgg = occupant.HasTag(GameTags.Egg);
            var item = new JObject
            {
                ["id"] = prefab?.InstanceID,
                ["prefab"] = prefab?.PrefabTag.Name,
                ["sessionObjectId"] = occupant.GetInstanceID(),
                ["kind"] = isEgg ? "egg" : occupant.HasTag(GameTags.Creature) ? "creature" : "other"
            };
            if (isEgg) EntityData.AddIncubation(item, occupant);
            detail["occupant"] = item;
            return detail;
        }

        /// <summary>抽取常见机器组件的运行计时、功率与产出字段。</summary>
        private static void AddComponentFields(GameObject go, JObject output)
        {
            var fields = new JObject();
            output["details"] = fields;
            ParticleResearch.Describe(go, fields);
            AddOperatingConditions(go, fields);
            var incubator = go.GetComponent<EggIncubator>();
            if (incubator != null) fields["incubator"] = ReadIncubator(incubator);
            CritterTransfer.Describe(go, fields);
            AddLogicPorts(go, fields);
            DeviceSettings.AddSensorReadings(go, fields);
            AddTimerFields(go, fields);
            // 只报告实际设备方向和原生就绪状态；不据此认定某个路人已完成洗手。
            var sanitizer = go.GetComponent<HandSanitizer>();
            if (sanitizer != null)
            {
                fields["washDirection"] = go.GetComponent<DirectionControl>()?.allowedDirection.ToString();
                fields["washReady"] = sanitizer.smi?.IsReady();
                fields["washOutputFull"] = sanitizer.smi?.OutputFull();
                fields["massKgPerUse"] = sanitizer.massConsumedPerUse;
                fields["washInput"] = sanitizer.consumedElement.ToString();
                fields["washOutput"] = sanitizer.outputElement.ToString();
                fields["diseaseRemovalCount"] = sanitizer.diseaseRemovalCount;
                fields["alwaysUse"] = sanitizer.alwaysUse;
                fields["canSanitizeStorage"] = sanitizer.canSanitizeStorage;
                fields["canSanitizeSuit"] = sanitizer.canSanitizeSuit;
            }
            // Operational 只表示运行条件。旱厕满载后仍可能为 true，要核对原生可用标签及清理工作。
            var toilet = go.GetComponent<Toilet>();
            if (toilet != null && toilet.smi != null)
            {
                var machine = toilet.smi;
                fields["toiletUsable"] = toilet.IsUsable();
                fields["usesRemaining"] = machine.GetFlushesRemaining();
                fields["usesMax"] = toilet.maxFlushes;
                fields["needsDirt"] = machine.RequiresDirtDelivery();
                fields["cleanChorePending"] = machine.cleanChore != null;
                fields["isClogged"] = machine.IsCloggedWithGunk;
                if (!toilet.IsUsable()) ((JArray)output["alerts"]).Add("旱厕当前不可使用，请检查剩余次数、清理与补料");
            }
            var consumer = go.GetComponent<EnergyConsumer>();
            if (consumer != null)
            {
                fields["powered"] = consumer.IsPowered;
                fields["connected"] = consumer.IsConnected;
                fields["wattsUsed"] = consumer.WattsUsed;
                var energy = EnergyMeter.Read(consumer);
                if (energy != null) fields["energyMeter"] = energy;
                if (!consumer.IsPowered) ((JArray)output["alerts"]).Add("未供电");
            }
            var battery = go.GetComponent<Battery>();
            if (battery != null)
            {
                fields["joules"] = battery.JoulesAvailable;
                fields["capacityJ"] = battery.Capacity;
            }
            var generator = go.GetComponent<Generator>();
            if (generator != null) fields["producing"] = generator.IsProducingPower();
            var converter = go.GetComponent<ElementConverter>();
            if (converter != null)
            {
                fields["inputs"] = JArray.FromObject(converter.consumedElements.Select(e => new {
                    tag=e.Tag.Name, ratedKgPerSec=e.MassConsumptionRate, averageKgPerSec=e.Rate }));
                fields["outputs"] = JArray.FromObject(converter.outputElements.Select(e => new {
                    element=e.elementHash.ToString(), ratedKgPerSec=e.massGenerationRate, averageKgPerSec=e.Rate }));
            }
            var door = go.GetComponent<Door>();
            if (door != null)
            {
                fields["doorOpen"] = door.IsOpen();
                fields["doorState"] = door.CurrentState.ToString();
                fields["requestedDoorState"] = door.RequestedState.ToString();
            }
            AddOilWellFields(go, fields);
        }

        /// <summary>读取 OilWellCap 的原生百分比、泄压阈值和公开生产参数。</summary>
        private static readonly FieldInfo OilWellStateField = typeof(OilWellCap).GetField("smi",
            BindingFlags.Instance | BindingFlags.NonPublic);
        private static readonly FieldInfo OilWellDepressurizePercentField = typeof(OilWellCap).GetField("depressurizePercent",
            BindingFlags.Instance | BindingFlags.NonPublic);
        /// <summary>对象存在不等于可领单，工作标志也不能证明已经排气。缺少读数保留为 null。</summary>
        internal static JObject OilWellWorkSnapshot(bool? choreObjectPresent, bool? workerPresent, bool? isWorking)
        {
            return JObject.FromObject(new {
                measured = choreObjectPresent.HasValue && workerPresent.HasValue && isWorking.HasValue,
                choreObjectPresent, workerPresent, isWorking
            });
        }

        private static void AddOilWellFields(GameObject gameObject, JObject fields)
        {
            var cap = gameObject.GetComponent<OilWellCap>();
            if (cap == null) return;
            fields["gasElement"] = cap.gasElement.ToString();
            fields["gasTemperatureK"] = cap.gasTemperature;
            fields["addGasRateKgPerSecond"] = cap.addGasRate;
            fields["maxGasPressure"] = cap.maxGasPressure;
            fields["releaseGasRateKgPerSecond"] = cap.releaseGasRate;
            fields["averageEmitRateKgPerSecond"] = cap.AverageEmitRate;
            var state = OilWellStateField?.GetValue(cap) as OilWellCap.StatesInstance;
            fields["depressurizeWork"] = OilWellWorkSnapshot(
                cap.RemoteDockChore != null, cap.worker != null, state?.sm?.working?.Get(state));
            if (OilWellDepressurizePercentField != null && OilWellDepressurizePercentField.FieldType == typeof(float))
                fields["requestedDepressurizePercent"] = (float)OilWellDepressurizePercentField.GetValue(cap);
            if (state == null) fields["pressurePercentUnavailable"] = true;
            else
            {
                fields["pressurePercent"] = state.GetPressurePercent();
                fields["needsDepressurizing"] = cap.NeedsDepressurizing();
            }
        }
    }
}
