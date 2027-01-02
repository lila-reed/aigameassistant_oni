using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;
using static Lila.OniMcp.McpInput;

namespace Lila.OniMcp
{
    /// <summary>其他 MOD 主动提供 JSON 快照，消费者不能指定程序集、类型、方法或文件。</summary>
    public static class OniDataProviders
    {
        /// <summary>仅允许游戏主线程注册与调用。</summary>
        private static readonly Dictionary<string, Func<string>> providers = new Dictionary<string, Func<string>>();

        /// <summary>在 OnAllModsLoaded 中用唯一静态 ID 注册，返回 JSON 对象字符串。</summary>
        public static void Register(string id, Func<string> snapshot)
        {
            if (string.IsNullOrWhiteSpace(id) || id.Length > 128 || snapshot == null) throw new ArgumentException("Invalid provider");
            providers.Add(id, snapshot);
        }

        /// <summary>由提供方在卸载时移除。</summary>
        public static bool Unregister(string id) => providers.Remove(id);

        /// <summary>公布自愿接入的提供方。</summary>
        internal static string[] Names() => providers.Keys.ToArray();

        /// <summary>限制单次快照大小和嵌套深度。</summary>
        internal static JObject Read(string id)
        {
            if (!providers.TryGetValue(id, out var read)) throw new ArgumentException("Provider not registered: " + id);
            string json = read();
            if (json == null || json.Length > 65536) throw new ArgumentException("Expected JSON object up to 65536 characters");
            using (var reader = new Newtonsoft.Json.JsonTextReader(new System.IO.StringReader(json)) { MaxDepth = 32 })
                return JObject.Load(reader);
        }
    }

    /// <summary>仅在 Unity 主线程构造标量快照及调用玩家操作。</summary>
    internal sealed class GameApi : IMcpGame
    {
        public void ShowPauseReason(string reason) => PauseNotice.Show(reason);

        /// <summary>公开的视图和控制动作。</summary>
        private static readonly Dictionary<string, HashedString> overlays = new Dictionary<string, HashedString>
        {
            ["none"] = OverlayModes.None.ID, ["oxygen"] = OverlayModes.Oxygen.ID,
            ["power"] = OverlayModes.Power.ID, ["temperature"] = OverlayModes.Temperature.ID,
            ["light"] = OverlayModes.Light.ID, ["decor"] = OverlayModes.Decor.ID,
            ["disease"] = OverlayModes.Disease.ID, ["rooms"] = OverlayModes.Rooms.ID,
            ["gas"] = OverlayModes.GasConduits.ID, ["liquid"] = OverlayModes.LiquidConduits.ID,
            ["automation"] = OverlayModes.Logic.ID, ["shipping"] = OverlayModes.SolidConveyor.ID,
            ["priorities"] = OverlayModes.Priorities.ID, ["crop"] = OverlayModes.Crop.ID
        };

        /// <summary>包含当前版本所有分组和合法参数。</summary>
        public JObject Catalog()
        {
            var actions = OrderActions.Describe();
            SandboxCommands.Describe(actions);
            actions["plant"] = "world,x,y,seed, optional originalOnly (boolean): request planting at a completed plot";
            actions["compost_food"] = "world,x,y,id, storageId required if stored in RationBox or Refrigerator: compost unreserved contaminated food";
            actions["diet"] = "world,id,prefab,permitted: adjust a live duplicant’s personal food or medicine permission";
            actions["uproot"] = "world,x,y,plantId: mark only the matching occupant of a completed plot for native uprooting";
            actions["uproot_wild"] = "world,x,y,id: mark exactly one visible wild plant by its plants id and root cell for native uprooting. Harvest ripe food first.";
            actions["connect"] = "world,x,y,x2,y2,layer,connected: join or snip two adjacent planned or completed utility segments";
            actions["rename"] = "id,name (1..40)";
            actions["schedule_plan"] = "shifts (4,6,8), assignments:[{id,shift (1-based)}], optional prefix, firstSleep (0..23), recreationBlocks and sleepBlocks (2..8). Create every shift including empty ones, no alarms or hygiene, standard 24-block crew only. Read schedules and crew.";
            actions["schedule"] = "id,offset (0..23 hours from source schedule). Default schedule only: optional recreationBlocks (2..8) and sleepBlocks (3..8) preserve start of sleep, move hygiene after sleep.";
            actions["generator_setting"] = "world,x,y,id,percent: native whole battery refill percentage (0..100), ManualGenerator or coal Generator only. Read generator_settings first.";
            actions["bottle_emptier_setting"] = "world,x,y,id,allowManualPump (boolean): set ordinary BottleEmptier manual-pump delivery permission. Read bottle_emptier_settings first. Does not set filters or limit delivered mass.";
            actions["suit_marker_setting"] = "world,x,y,id,requireVacancy (boolean): set the native SuitMarker vacancy-only return option. Read suit_marker_settings and verify return capacity first.";
            actions["work_priority"] = "id,categories: array of crew workPriorities keys,priority 0..5";
            actions["learn_skill"] = "id,skillId: spend a naturally acquired skill point when native requirements and morale allow";
            actions["manual_delivery"] = "No Manual Delivery: read manual_delivery first. world,x,y,layer,id,direction (store or pickup),allowManual (boolean), optional hold (true: allow manual after automation timeout).";
            actions["dss_edit"] = "Visible DSS candidate only. Read dss_candidates first. candidateId,fingerprint, either attributes (preserve total) or interests (same count). Never prints or accepts.";
            actions["suit_request"] = "world,x,y,id,request (boolean): order or cancel a normal delivery to an empty atmo suit dock. Read suit_dock first.";
            actions["printing_open"] = "No arguments. Open a ready native printing pod in the active world. Inspect printing_pod first.";
            actions["printing_close"] = "No arguments. Close the displayed offer without accepting or rejecting it.";
            actions["printing_accept"] = "candidateId,fingerprint from dss_candidates. Accept one visible duplicant through the native pod.";
            actions["capture"] = actions["cancel_capture"] = "world,id from ranch_order. Mark or unmark a visible Hatch for native wrangling.";
            actions["attack"] = actions["cancel_attack"] = "world,id from ranch_order. Mark or unmark one visible Hatch for native attack.";
            actions["device_setting"] = "world,x,y, optional layer and supported native filter/valve/sensor/battery parameters, critter_count_sensor uses thresholdCount (integer), activateAboveThreshold, countCritters, countEggs, plus washDirection (Any, Left, Right) only for WashBasin and WashSink, or signalGreen (boolean) only for LogicSwitch. Ambient gas/liquid element sensors accept filterElementId, FILTER/BUFFER gates accept delaySeconds (layer LogicGate). RemoteWorkTerminal accepts only remoteDock {x,y} in the same world or {clear:true} while paused and idle. Read remoteController.dock and machine.details.remoteDock on the dock. IceMachine uses iceProduct (one of iceProducts; read processing/output iceStage in machine.inventory). Inspect device_settings first.";
            actions["disinfection"] = "enabled (boolean): set the global automatic disinfection switch. Read back with query group disinfection.";
            actions["duplicant_default_priority"] = "choreGroup,priority 0..5: set the native per-colony default personal priority used for new duplicants";
            actions["duplicant_default_diet"] = "tag,permitted (boolean): set whether new duplicants may consume a discovered food or medicine";
            actions["door_default_permission"] = "world,x,y,optional layer,tag,permission: set the target door default for Both,GoLeft,GoRight or Neither";
            actions["recipe_order"] = "world,x,y,recipeId,count, optional layer: set native production queue. Inspect recipe_orders first.";
            actions["stock_setting"] = "world,x,y, optional layer,id,addTags,removeTags,capacityKg,creatureLimit,onlyFetchMarkedItems. Critter stations use integer creatureLimit instead of capacityKg. Check stock_settings first.";
            actions["deconstruct_layer"] = "world,x,y,layer, optional id: mark only this object on the requested layer";
            actions["mop"] = "world,x,y: request normal mopping on a supported liquid cell";
            actions["cancel_mop"] = "world,x,y: cancel only a MopPlacer";
            actions["dig_area"] = "world,x,y,width,height (max 48 cells, skips empty and existing orders)";
            actions["build_line"] = "world,x,y,x2,y2,prefab (Ladder or Tile),materials. Straight inclusive, max 24";
            actions["auto_harvest"] = "x,y,world,enabled (boolean)";
            actions["cancel_build"] = "x,y,world,layer (exact ObjectLayer name from layers)";
            actions["build"] = "x,y,world,prefab,materials (ordered strings from build_check); optional orientation (default Neutral), connections bitmask to existing or planned neighbors (L1 R2 U4 D8)";
            actions["building_enabled"] = "id,enabled (boolean), may require a duplicant";
            actions["research_target"] = "techId, replaces current queue with this technology and prerequisites";
            actions["clear_research"] = "Clear current research queue";
            actions["pause"] = "Pause if running";
            actions["resume"] = "Unpause once";
            actions["speed"] = "level: 1, 2 or 3 (normal, fast, fastest)";
            actions["save"] = "Overwrite the current save";
            actions["camera"] = "x,y, optional zoom 2..20. Target a visible cell";
            actions["select"] = "x,y,layer (ObjectLayer name from layers)";
            actions["deselect"] = "Clear selection";
            actions["overlay"] = string.Join(", ", overlays.Keys) + " (argument: mode)";
            return JObject.FromObject(new {
                groups = new[] { "blueprint","oxygen_report","farm","plant_seeds","crop_meter","pickup_stacks","room","habitat","pond","critter_diet","room_heat","pipe_route","pipe_meter","rail_meter","droplet_meter","fall_column","sweeper_reach","machine","difficulty","sandbox", "sandbox_sample", "sandbox_entities", "status", "view", "cells", "layers", "pipes", "elements", "building_defs", "recipes", "technologies", "notifications", "power", "build_check", "survey", "facility", "crew", "crew_skills", "consumable_rules", "food_access", "navigation", "mop_status", "disinfection", "duplicant_defaults", "door_settings", "device_settings", "production_meter", "conduit_meter", "recipe_orders", "stock_settings", "mods", "mod_data", "compatibility", "manual_delivery", "dss_candidates" }
                    .Concat(new[] { "crew_audit", "suit_dock", "ranch_order", "printing_pod", "generator_settings",
                        "bottle_emptier_settings", "suit_marker_settings", "dashboard", "dashboard_report" })
                    .Concat(EntityData.GROUPS).Concat(SystemData.GROUPS),
                actions, providers = OniDataProviders.Names(),
                query = "group, optional offset (0), limit (50, max 200) for paged groups. cells/layers/pipes: global x,y and optional width,height (max 256 cells). cells: optional backwall=true adds only each visible cell natural BackwallManager material, or explicit null when empty. It remains separate from foreground mass and ObjectLayer backwall buildings. Also adds openToSpace and spaceBiome booleans for that visible cell. reports navigableLiquid on visible liquids with known cover. Optional particles=true (max 128 cells) lists visible falling droplets and moving bubbles apart from grid masses. Optional falling temperatureK needs a matching native mass. This is inventory, not a flow rate. pipes: optional flow=true for outgoing direction masks and last transfer with no timestamp; power: x,y; build_check: x,y,world,prefab, optional orientation; blueprint: prefab, optional orientation (rotated offsets and ports, cost, power and layer). consumable_rules: prefab, optional world. If inventoryReady=false, stock and material checks are pending the game inventory scan; oxygen_report: previous/current kg; survey: optional center x,y,width,height,element; fluidsOnly=true requires center x,y,width,height (max 64x48), no element; reports visible grid gas/liquid incl. airflow/mesh, excludes pipes and machine storage. With fluidsOnly=true, connected=true adds centerFluid, same element via four neighbors inside this view (subset, partial at unknown or view edge, not flow); facility: x,y,world; navigation: world,x,y (foot position per duplicant), optional positive pickupId of an exposed ground stack here for pickupReachable and pickupFromX/Y; crew, difficulty, disinfection, duplicant_defaults: no additional parameters; farm,room,machine: world,x,y. farm: compare plantAtmosphere.currentArea accepted cells and meanAcceptedKg with nativeSmoothedPressureKg, nativeState and actual growth. machine: optional layer (Building, AttachableBuilding, FoundationTile, LogicGate) for overlapping devices; critter_diet: active world,x,y and positive critterId from habitat, one visible critter, optional offset,limit (8/24), diet tags and native rates, not confirmed intake. pond: active world,x,y water cell or station=true at FishPickUp/FishDeliveryPoint, optional toX,toY water target. Check complete, connected, liquids vs inStartRoomLiquids and visibleRequiredCells vs nativeRequiredCells. Match station counts separately. Water connections do not prove swim paths. habitat and room_heat: active world,x,y, optional offset,limit (default 8, max 24). Visible room, bounded near point in large caverns. habitat: critters (foodEnergy in kcal, signed rawDeltaKcalPerSecond at current metabolism, careEffects), plants (vine / towerKelp with branchGrown and fruitReady), flueCoral.bubbleMeter (emission), surfaceAir.requestMeter (request only), oxygenPool (grid and bubble stock), exposed ground eggs. sweeper_reach: active world,x,y,toX,toY, visible Auto-Sweepers covering both cells (cached). fall_column: active world,x,y and optional toY (up to 64 cells inclusive). Hypothetical clearing, only contiguous unstable solids directly above and first visible solid below. droplet_meter: active world,x,lower y,upper toY incl. (max 128),liquid element. Compare same meterId before/after, requested vs submitted masses and inFlight change, not delivery. rail_meter: active world,x,y,toX,toY, exact prefab. Compare unchanged meterId after play. Matched cargo visits only, not delivered mass or proof of route. pipe_meter: active world,x,y, optional layer liquid/gas. First read starts a passive per-cell meter. Compare matched meterId deltas after normal play. Optional meterId and afterStep (prior steps) together, plus optional thresholdK, return a window of up to 2048 updates, with extrema and first below/above times. Check window.available and ambiguousSteps. Adjacent outgoing transfers only. Ambiguous or split steps excluded. pipe_route: active world,x,y, optional layer liquid (default), gas or solid, paired toX,toY and/or avoidX,avoidY, offset,limit (default 8, max 24). Visible pipes and directed bridges. Optional flow=true on liquid/gas adds permitted directions to compare flow.route with structural route. Neither proves transfer. room_heat: side temperature contrasts and groups of pipe/rail contents in room and rim, temperatureOrder compares packet/pipe/cell at the same coordinate, not heat flux; door_settings and device_settings: required world,x,y, optional layer, no offset/limit; machine.details and device_settings: sensor outputGreen is local, ambient sampleMeanKelvin / pressure sampleMeanKg are cached (check cell and logicPorts); plant_seeds: optional world,seed,offset,limit; pickup_stacks: optional world,prefab,offset,limit; crop_meter: optional world,offset,limit; sandbox: no args, sandbox_sample: world,x,y, sandbox_entities: search,offset,limit. Sandbox writes require enabled+paused, optional session from sandbox; mod_data: provider. Entity groups allow id. items/food/eggs/critters/plants also allow exact prefab and world before paging. food is Edible only. Use items or pickup_stacks with prefab for feed such as Nori. Filtered pickup_stacks.inventory.byLocation covers all pages. resources/world_resources allow tag to read amount.",
                coordinates = "Global grid, origin bottom left; world id in world. Temperatures K, mass kg.",
                limits = new { batch = 16, watches = 16, events = 256, receipts = 128 }
            });
        }

        // 游戏弹窗和异常页会额外持有暂停。以恢复指令相同的原生条件识别这类状态。
        internal static bool PauseLocked(SpeedControlScreen speed)
        {
            if (!speed.IsPaused) return false;
            var field = HarmonyLib.AccessTools.Field(typeof(SpeedControlScreen), "pauseCount");
            return field == null || !(field.GetValue(speed) is int count) || count != 1;
        }

        private static readonly SimulationObservation observation = new SimulationObservation();

        internal static double ObserveClock(double seconds) => observation.Sample(Mod.Bridge?.identity.Session, seconds);

        // 首次请求 status 才订阅。表不持有旧游戏的强引用，换档后旧电路与订阅一起释放。
        private static readonly System.Runtime.CompilerServices.ConditionalWeakTable<LogicCircuitManager, AutomationObservation>
            automationMeters = new System.Runtime.CompilerServices.ConditionalWeakTable<LogicCircuitManager, AutomationObservation>();

        private static AutomationObservation StartAutomationMeter(LogicCircuitManager manager)
        {
            var meter = new AutomationObservation();
            manager.onLogicTick += () => meter.Tick(LogicCircuitManager.ClockTickInterval);
            return meter;
        }

        internal static JObject ReadAutomationClock(double time)
        {
            var manager = Game.Instance?.logicCircuitManager;
            return manager == null ? null : automationMeters.GetValue(manager, StartAutomationMeter)
                .Sample(Mod.Bridge?.identity.Session, time, LogicCircuitManager.ClockTickInterval);
        }

        /// <summary>当前时钟、速度、活动世界和网格。</summary>
        private static JObject StatusData()
        {
            var clock = GameClock.Instance;
            var speed = SpeedControlScreen.Instance;
            return JObject.FromObject(new {
                sandboxEnabled = SandboxCommands.Enabled, inventoryReady = SystemData.InventoryReady, cycle = GameUtil.GetCurrentCycle(), cycleFraction = clock.GetCurrentCycleAsPercentage(),
                cycleSeconds = clock.GetTimeSinceStartOfCycle(), night = clock.IsNighttime(),
                timeSeconds = clock.GetTimeAsDouble(), observedSimulationSeconds = ObserveClock(clock.GetTimeAsDouble()),
                automationClock = ReadAutomationClock(clock.GetTimeAsDouble()),
                duplicants = Components.LiveMinionIdentities.Count,
                width = Grid.WidthInCells, height = Grid.HeightInCells, activeWorld = ClusterManager.Instance.activeWorldId,
                paused = speed.IsPaused, pauseLocked = PauseLocked(speed), speed = speed.GetSpeed() + 1, focused = Application.isFocused
            });
        }

        /// <summary>视角与所选物体。</summary>
        private static JObject View()
        {
            var camera = CameraController.Instance;
            var pos = camera.transform.position;
            var selected = SelectTool.Instance.selected;
            return JObject.FromObject(new {
                x = pos.x, y = pos.y, zoom = camera.OrthographicSize,
                overlay = overlays.FirstOrDefault(entry => entry.Value == OverlayScreen.Instance.GetMode()).Key,
                selected = selected == null ? null : selected.GetName(),
                cell = selected == null ? -1 : Grid.PosToCell(selected.transform.position)
            });
        }

        /// <summary>只转换请求页内的静态定义。</summary>
        private static JObject Page<T>(List<T> source, int offset, int limit, Func<T, object> project)
        {
            return JObject.FromObject(new { total = source.Count, items = source.Skip(offset).Take(limit).Select(project) });
        }

        /// <summary>每个查询独立检查参数。</summary>
        public JObject Read(JObject query)
        {
            string group = Text(query, "group");
            switch (group)
            {
                case "dashboard": case "dashboard_report": return Dashboard.Read(query);
                case "farm": return Farm.Read(query);
                case "plant_seeds": return Farm.Seeds(query);
                case "pickup_stacks": return PickupStacks.Read(query);
                case "crop_meter": return CropMeter.Read(query);
                case "machine": return RoomAnalysis.Machine(query);
                case "room": return RoomAnalysis.Room(query);
                case "critter_diet":
                case "habitat":
                case "room_heat": return Habitat.Read(query);
                case "pond": return Habitat.ReadPond(query);
                case "pipe_route": return PipeRoute.Read(query);
                case "pipe_meter": return PipeMeter.Read(query);
                case "rail_meter": return RailMeter.Read(query);
                case "droplet_meter": return DropletMeter.Read(query);
                case "fall_column": return Survey.FallRisk(query);
                case "sweeper_reach": return Survey.SweeperReach(query);
                case "difficulty":
                    Only(query, "group");
                    var settings = CustomGameSettings.Instance;
                    return JObject.FromObject(new {
                        colony = SaveGame.Instance?.BaseName,
                        saveId = Mod.Bridge?.identity.SaveId,
                        session = Mod.Bridge?.identity.Session,
                        planRefs = Mod.Bridge?.identity.LoadedPlanRefs ?? new JObject(),
                        planLinked = Mod.Bridge?.identity.PlanLinked ?? false,
                        modVersion = McpProtocol.MOD_VERSION,
                        compatibility = OptionalMods.Summary(),
                        dlc = string.Join("+", DlcManager.GetActiveDLCIds().Select(id => string.IsNullOrEmpty(id) ? "base" : id).OrderBy(id => id)),
                        trainingFeedback = Mod.Bridge?.identity.TrainingFeedback ?? false,
                        sandbox = SandboxCommands.Enabled,
                        levels = settings.QualitySettings.Values.Where(c =>
                            new[] {"CalorieBurn","Stress","Morale","ImmuneSystem","Durability","StressBreaks"}.Contains(c.id))
                            .ToDictionary(c => c.id, c => settings.GetCurrentQualitySettingLevelId(c))
                    });
                case "sandbox": return SandboxCommands.Status(query);
                case "sandbox_sample": return SandboxCommands.Sample(query);
                case "sandbox_entities": return SandboxEntities.Read(query);
                case "crew": return Crew.Read(query);
                case "crew_audit": return CrewAudit.Read(query);
                case "suit_dock": return SuitDock.Inspect(query, false);
                case "generator_settings": return GeneratorSettings.Read(query);
                case "bottle_emptier_settings": return BottleEmptierSettings.Read(query);
                case "suit_marker_settings": return SuitMarkerSettings.Read(query);
                case "printing_pod":
                    Only(query, "group", "offers");
                    if (query["offers"] != null && query["offers"].Type != JTokenType.Boolean)
                        throw new ArgumentException("Expected boolean offers");
                    return (bool?)query["offers"] == true ? PrintingPod.ReadVisible(OptionalMods.Require("dss"), new JObject()) : PrintingPod.Readiness();
                case "ranch_order": return RanchOrders.Read(query);
                case "crew_skills": return CrewSkills.Read(query);
                case "food_access": return FoodAccess.Read(query);
                case "consumable_rules": return ConsumableRules.Read(query);
                case "navigation": return Survey.Navigation(query);
                case "mop_status": return MopOrders.Read(query);
                case "compatibility": Only(query,"group"); return OptionalMods.Summary();
                case "manual_delivery": return JObject.FromObject(CompatDelivery.Read(OptionalMods.Require("delivery"), query));
                case "dss_candidates": return OptionalMods.Query(query);
                case "device_settings": return DeviceSettings.Read(query);
                case "disinfection":
                    if (SaveGame.Instance == null) throw new InvalidOperationException("Colony settings are unavailable");
                    return DisinfectionSettings.Read(query, SaveGame.Instance.enableAutoDisinfect);
                case "duplicant_defaults": return DuplicantDefaults.Read(query);
                case "door_settings": return DoorSettings.Read(query);
                case "production_meter": return ProductionMeter.Read(query);
                case "conduit_meter": return ConduitMeter.Read(query);
                case "recipe_orders": return RecipeOrders.Read(query);
                case "stock_settings": return StockSettings.Read(query);
                case "survey": return Survey.Read(query);
                case "facility": return Survey.Facility(query);
                case "build_check": return Planning.Plan(query, false);
                case "power":
                    Only(query, "group", "x", "y");
                    int target = Target(query);
                    var circuits = Game.Instance.circuitManager;
                    ushort circuit = circuits.GetCircuitID(target);
                    if (circuit == CircuitManager.INVALID_ID) return new JObject { ["connected"] = false };
                    // 原生本轮可分配量按首块非空电池乘参与数计算，不能用于异容量电池的存量核算。
                    var batteries = circuits.GetBatteriesOnCircuit(circuit);
                    return JObject.FromObject(new {
                        connected = true, circuit, usedW = circuits.GetWattsUsedByCircuit(circuit),
                        // U60 逐台判断 IsProducingPower，再相加 WattageRating。保留旧数值，声明口径。
                        generatedW = circuits.GetWattsGeneratedByCircuit(circuit),
                        generatedWKind = "activeRatingSum",
                        potentialW = circuits.GetPotentialWattsGeneratedByCircuit(circuit),
                        requiredW = circuits.GetWattsNeededWhenActive(circuit),
                        safeW = circuits.GetMaxSafeWattageForCircuit(circuit),
                        joules = circuits.GetJoulesAvailableOnCircuit(circuit),
                        batteryCount = batteries.Count,
                        storedJ = batteries.Sum(battery => (double)battery.JoulesAvailable),
                        capacityJ = batteries.Sum(battery => (double)battery.Capacity)
                    });
                case "status": Only(query, "group"); return StatusData();
                case "blueprint": return Planning.Blueprint(query);
                case "oxygen_report": Only(query, "group"); return ColonySignals.Oxygen();
                case "view": Only(query, "group"); return View();
                case "cells": case "layers": case "pipes": return Region(group, query);
                case "mod_data":
                    Only(query, "group", "provider");
                    return OniDataProviders.Read(Text(query, "provider"));
            }
            bool entity = EntityData.GROUPS.Contains(group);
            bool resource = group == "resources" || group == "world_resources";
            EntityFilter filter = default;
            if (entity) filter = new EntityFilter(group, query);
            else if (resource) Only(query, "group", "offset", "limit", "tag");
            else Only(query, "group", "offset", "limit");
            int offset = Int(query, "offset", 0, 10000000, 0);
            int limit = Int(query, "limit", 1, 200, 50);
            if (entity) return EntityData.Read(group, offset, limit,
                query["id"] == null ? (int?)null : Int(query, "id", 0, int.MaxValue), filter);
            if (resource && query["tag"] != null) return SystemData.Resource(Text(query, "tag"), group == "world_resources");
            if (SystemData.GROUPS.Contains(group)) return SystemData.Read(group, offset, limit);
            switch (group)
            {
                case "notifications":
                    var messages = (List<Notification>)HarmonyLib.AccessTools.Field(typeof(NotificationManager), "notifications")
                        .GetValue(NotificationManager.Instance);
                    return Page(messages, offset, limit, n => new { title = n.titleText, type = n.Type.ToString(), gameTime = n.GameTime });
                case "technologies": return Page(Db.Get().Techs.resources, offset, limit, t => SystemData.Technology(t));
                case "recipes": return Page(ComplexRecipeManager.Get().recipes, offset, limit, r => new {
                    r.id, seconds = r.time, fabricators = r.fabricators?.Select(f => f.Name),
                    inputs = r.ingredients?.Select(i => new { tag = i.material.Name, i.amount }),
                    outputs = r.results?.Select(i => new { tag = i.material.Name, i.amount })
                });
                case "mods": return Page(Global.Instance.modManager.mods, offset, limit, m => new {
                    id = m.staticID, title = m.label.title, version = m.packagedModInfo?.version,
                    enabled = m.IsEnabledForActiveDlc(), active = m.IsActive()
                });
                case "elements": return Page(ElementLoader.elements, offset, limit, e => new {
                    id = e.id.ToString(), e.name, state = e.state.ToString(), phase = McpElementPhase.Resolve(e.IsGas, e.IsLiquid, e.IsSolid, e.id == SimHashes.Vacuum), e.hardness, e.specificHeatCapacity,
                    e.thermalConductivity, defaultMassKg = e.defaultValues.mass, lowK = e.lowTemp, highK = e.highTemp,
                    lowTarget = e.lowTempTransitionTarget.ToString(), highTarget = e.highTempTransitionTarget.ToString()
                });
                case "building_defs": return Page(Assets.BuildingDefs, offset, limit, b => new {
                    prefab = b.PrefabID, width = b.WidthInCells, height = b.HeightInCells,
                    consumeW = b.EnergyConsumptionWhenActive, produceW = b.GeneratorWattageRating, massKg = b.Mass, materials = b.MaterialCategory
                });
                default: throw new ArgumentException("Unknown group: " + group);
            }
        }

        /// <summary>读取气管或液管内的流体。</summary>
        private static object Pipe(ConduitFlow flow, int cell, bool includeFlow)
        {
            if (flow == null || !flow.HasConduit(cell)) return null;
            var c = flow.GetContents(cell);
            var content = new { element = c.element.ToString(), massKg = c.mass, temperatureK = c.temperature, c.diseaseIdx, c.diseaseCount };
            if (!includeFlow) return content;
            var result = JObject.FromObject(content);
            var conduit = flow.GetConduit(cell);
            if (conduit.idx < 0) return result;
            var last = conduit.GetLastFlowInfo(flow);
            result["flow"] = DescribeFlow((int)flow.GetPermittedFlow(cell), (int)last.direction, last.contents.element.ToString(), last.contents.mass);
            return result;
        }

        // ConduitFlow 的方向位与 layers.connections 不同，对外只使用后一种约定。
        internal static int PipeDirections(int flags)
        {
            int mask = 0;
            if ((flags & (int)ConduitFlow.FlowDirections.Left) != 0) mask |= 1;
            if ((flags & (int)ConduitFlow.FlowDirections.Right) != 0) mask |= 2;
            if ((flags & (int)ConduitFlow.FlowDirections.Up) != 0) mask |= 4;
            if ((flags & (int)ConduitFlow.FlowDirections.Down) != 0) mask |= 8;
            return mask;
        }

        internal static JObject DescribeFlow(int allowed, int last, string element, float kg)
        {
            var info = new JObject { ["permittedOutputs"] = PipeDirections(allowed) };
            int direction = PipeDirections(last);
            // 原生快照无时间戳。这条记录可能比当前管包更早，不对它求每秒速率。
            if (direction != 0 && kg > 0 && !float.IsInfinity(kg))
                info["lastTransfer"] = new JObject { ["direction"] = direction, ["element"] = element, ["massKg"] = kg };
            return info;
        }

        /// <summary>按从左至右、从下至上读取全局网格。未探明格不返回内部数据。</summary>
        private static JObject Region(string group, JObject query)
        {
            if (group == "pipes") Only(query, "group", "x", "y", "width", "height", "flow");
            else if (group == "cells") Only(query, "group", "x", "y", "width", "height", "particles", "backwall");
            else Only(query, "group", "x", "y", "width", "height");
            bool includeBackwall = NaturalBackwall.Requested(group, query);
            if (query["flow"] != null && query["flow"].Type != JTokenType.Boolean)
                throw new ArgumentException("flow 必须为布尔值");
            bool includeFlow = (bool?)query["flow"] == true;
            int left = Int(query, "x", 0, Grid.WidthInCells - 1);
            int bottom = Int(query, "y", 0, Grid.HeightInCells - 1);
            int width = Int(query, "width", 1, Grid.WidthInCells - left, 1);
            int height = Int(query, "height", 1, Grid.HeightInCells - bottom, 1);
            if (width * height > 256) throw new ArgumentException("Region exceeds 256 cells");
            var moving = group == "cells" && ParticleSnapshot.Requested(query, width * height) ? new MovingFluids() : null;
            var rails = new RailSnapshot();
            var rows = new JArray();
            for (int y = bottom; y < bottom + height; y++)
            for (int x = left; x < left + width; x++)
            {
                int cell = Grid.XYToCell(x, y);
                bool visible = Grid.IsWorldValidCell(cell) && Grid.IsVisible(cell);
                var row = JObject.FromObject(new { x, y, cell, visible, world = (int)Grid.WorldIdx[cell] });
                rows.Add(row);
                if (!visible) continue;
                if (group == "cells")
                {
                    row["element"] = Grid.Element[cell].id.ToString();
                    row["massKg"] = Grid.Mass[cell];
                    row["temperatureK"] = Grid.Temperature[cell];
                    row["solid"] = Grid.Solid[cell];
                    row["unstable"] = Grid.Solid[cell] && Grid.Element[cell].IsUnstable;
                    row["foundation"] = Grid.Foundation[cell];
                    row["buriedMarker"] = BuriedMarkers.HasMarker(cell);
                    row["light"] = Grid.LightIntensity[cell];
                    row["decor"] = Grid.Decor[cell];
                    row["radiation"] = Grid.Radiation[cell];
                    row["diseaseIdx"] = Grid.DiseaseIdx[cell];
                    row["diseaseCount"] = Grid.DiseaseCount[cell];
                    row["sunlight"] = Grid.ExposedToSunlight[cell];
                    if (includeBackwall) NaturalBackwall.Add(row, cell, NaturalBackwall.Observe);
                    FishWater.DescribeLiquid(row, cell);
                    moving?.ReadVisible(cell, x, y);
                }
                else if (group == "layers")
                {
                    var objects = new JObject();
                    for (int i = 0; i < (int)ObjectLayer.NumLayers; i++)
                    {
                        var go = Grid.Objects[cell, i];
                        if (go == null) continue;
                        if ((ObjectLayer)i == ObjectLayer.Pickupables)
                        {
                            // 层表只展示同格链中第一个明露对象。跳过在途物，不遮住后面的散堆。
                            var node = go.GetComponent<Pickupable>()?.objectLayerListItem;
                            go = null;
                            for (; node != null; node = node.nextItem)
                            {
                                var item = node.gameObject;
                                var pickup = item == null ? null : item.GetComponent<Pickupable>();
                                if (BuriedMarkers.IsExposed(pickup, cell) && pickup.storage == null && !rails.CellOf(pickup).HasValue)
                                {
                                    go = item;
                                    break;
                                }
                            }
                            if (go == null) continue;
                        }
                        var prefab = go.GetComponent<KPrefabID>();
                        var utility = go.GetComponent<KAnimGraphTileVisualizer>();
                        objects[((ObjectLayer)i).ToString()] = JObject.FromObject(new {
                            id = prefab == null ? go.GetInstanceID() : prefab.InstanceID,
                            prefab = prefab == null ? go.name : prefab.PrefabTag.Name
                        });
                        var layer = objects[((ObjectLayer)i).ToString()];
                        var finished = go.GetComponent<BuildingComplete>();
                        if (finished != null)
                        {
                            layer["complete"] = true;
                            if (finished.Orientation != Orientation.Neutral)
                                layer["orientation"] = finished.Orientation.ToString();
                        }
                        else if (go.GetComponent<BuildingUnderConstruction>() != null) layer["complete"] = false;
                        if (utility != null)
                        {
                            layer["connections"] = (int)utility.Connections;
                            var planned = SandboxBuild.PlannedMask(utility, cell);
                            if (planned != utility.Connections) layer["plannedConnections"] = (int)planned;
                        }
                    }
                    row["layers"] = objects;
                }
                else
                {
                    var pipes = JObject.FromObject(new {
                        gas = Pipe(Game.Instance.gasConduitFlow, cell, includeFlow), liquid = Pipe(Game.Instance.liquidConduitFlow, cell, includeFlow)
                    });
                    LogicPipeSnapshot.AddTo(pipes, ReplayGame.ReadLogic(cell));
                    var rail = Game.Instance.solidConduitFlow;
                    if (rail != null && rail.HasConduit(cell))
                    {
                        var cargo = ReplayGame.SolidCargo(rail, cell);
                        pipes["solid"] = cargo == null || cargo.Mass <= 0f
                            ? new JObject { ["massKg"] = 0f }
                            : new JObject { ["massKg"] = cargo.Mass, ["element"] = cargo.ElementID.ToString(), ["temperatureK"] = cargo.Temperature };
                    }
                    row["pipes"] = pipes;
                }
            }
            var result = new JObject { ["total"] = rows.Count, ["items"] = rows };
            if (moving != null) result["particles"] = moving.Result();
            return result;
        }

        /// <summary>相机和选择工具只能指向有效、已探索的格子。</summary>
        private static int Target(JObject args)
        {
            int cell = Grid.XYToCell(Int(args, "x", 0, Grid.WidthInCells - 1), Int(args, "y", 0, Grid.HeightInCells - 1));
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell)) throw new ArgumentException("Cell unavailable");
            return cell;
        }

        /// <summary>返回主线程实际结果，异步视图移动只报告目标已设置。</summary>
        public JObject Execute(string action, JObject args)
        {
            var speed = SpeedControlScreen.Instance;
            if (action.StartsWith("sandbox_", StringComparison.Ordinal))
                return SandboxCommands.Execute(action, args);
            switch (action)
            {
                case "plant": return Farm.Plant(args);
                case "uproot": return Farm.Uproot(args);
                case "uproot_wild": return WildUproot.Order(args);
                case "compost_food": return PickupStacks.CompostFood(args);
                case "diet": return ConsumableRules.Apply(args);
                case "connect":
                    int from = Target(args);
                    if (Int(args,"world",0,254) != Grid.WorldIdx[from] || Grid.WorldIdx[from] != ClusterManager.Instance.activeWorldId)
                        throw new ArgumentException("Expected active world");
                    return SandboxBuild.Connect(args, from);
                case "rename": case "schedule": case "schedule_plan": case "work_priority": return Crew.Execute(action, args);
                case "learn_skill": return CrewSkills.Learn(args);
                case "manual_delivery": return JObject.FromObject(CompatDelivery.Apply(OptionalMods.Require("delivery"), args));
                case "dss_edit": return JObject.FromObject(CompatDss.Apply(OptionalMods.Require("dss"), args));
                case "suit_request": return SuitDock.Inspect(args, true);
                case "generator_setting": return GeneratorSettings.Set(args);
                case "bottle_emptier_setting": return BottleEmptierSettings.Set(args);
                case "suit_marker_setting": return SuitMarkerSettings.Set(args);
                case "printing_open": return PrintingPod.Open(args);
                case "printing_close": return PrintingPod.Cancel(args);
                case "printing_accept": return PrintingPod.Accept(OptionalMods.Require("dss"), args);
                case "capture": case "cancel_capture": case "attack": case "cancel_attack":
                    return RanchOrders.Execute(action, args);
                case "device_setting": return DeviceSettings.Set(args);
                case "disinfection":
                    if (SaveGame.Instance == null) throw new InvalidOperationException("Colony settings are unavailable");
                    var disinfectionSave = SaveGame.Instance;
                    return DisinfectionSettings.Set(args, () => disinfectionSave.enableAutoDisinfect,
                        enabled => disinfectionSave.enableAutoDisinfect = enabled);
                case "duplicant_default_priority": return DuplicantDefaults.SetPriority(args);
                case "duplicant_default_diet": return DuplicantDefaults.SetDiet(args);
                case "door_default_permission": return DoorSettings.Set(args);
                case "recipe_order": return RecipeOrders.Set(args);
                case "stock_setting": return StockSettings.Set(args);
                case "deconstruct_layer": return StockSettings.Deconstruct(args);
                case "mop": return MopOrders.Apply(args, true);
                case "cancel_mop": return MopOrders.Apply(args, false);
                case "dig_area": case "build_line": return Survey.Orders(action, args);
                case "build": return Planning.Plan(args, true);
                case "building_enabled": return Planning.Building(args);
                case "research_target": case "clear_research": return Planning.ResearchTarget(args, action == "clear_research");
                case "pause": case "resume":
                    Only(args);
                    if (action == "pause" && !speed.IsPaused) speed.Pause(false);
                    else if (action == "resume" && speed.IsPaused)
                    {
                        if (PauseLocked(speed))
                            throw new InvalidOperationException("Game pause lock is active");
                        speed.Unpause(false);
                    }
                    if (speed.IsPaused != (action == "pause")) throw new InvalidOperationException("Game pause lock is active");
                    return StatusData();
                case "speed":
                    Only(args, "level");
                    speed.SetSpeed(Int(args, "level", 1, 3) - 1);
                    return StatusData();
                case "save":
                    Only(args);
                    Mod.SaveCurrent(Game.Instance);
                    return new JObject { ["saved"] = true };
                case "camera":
                    Only(args, "x", "y", "zoom");
                    int target = Target(args);
                    var camera = CameraController.Instance;
                    camera.SetTargetPos(Grid.CellToPos(target), Int(args, "zoom", 2, 20, 10), false);
                    return new JObject { ["targetCell"] = target };
                case "overlay":
                    Only(args, "mode");
                    if (!overlays.TryGetValue(Text(args, "mode"), out var mode)) throw new ArgumentException("Unknown overlay");
                    if (OverlayScreen.Instance.GetMode() != mode) OverlayScreen.Instance.ToggleOverlay(mode, false);
                    if (OverlayScreen.Instance.GetMode() != mode) throw new InvalidOperationException("Overlay unavailable");
                    return View();
                case "select":
                    Only(args, "x", "y", "layer");
                    string key = Text(args, "layer");
                    if (!Enum.TryParse(key, out ObjectLayer layer) || layer.ToString() != key || (int)layer < 0 || layer >= ObjectLayer.NumLayers)
                        throw new ArgumentException("Invalid layer");
                    var go = Grid.Objects[Target(args), (int)layer];
                    var selectable = go == null ? null : go.GetComponent<KSelectable>();
                    if (selectable == null) throw new InvalidOperationException("No selectable object");
                    SelectTool.Instance.Select(selectable, true);
                    return View();
                case "deselect":
                    Only(args);
                    SelectTool.Instance.Select(null, true);
                    return View();
                default: return OrderActions.Execute(action, args);
            }
        }
    }
}
