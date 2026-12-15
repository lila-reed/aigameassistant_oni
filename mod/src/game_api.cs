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
            actions["connect"] = "world,x,y,x2,y2,layer,connected: join or snip two adjacent planned or completed utility segments";
            actions["rename"] = "id,name (1..40)";
            actions["schedule"] = "id,offset (0..23 hours from source schedule)";
            actions["work_priority"] = "id,categories: array of crew workPriorities keys,priority 0..5";
            actions["learn_skill"] = "id,skillId: spend a naturally acquired skill point when native requirements and morale allow";
            actions["device_setting"] = "world,x,y, optional layer and supported native filter/valve/sensor/battery parameters. Inspect device_settings first.";
            actions["disinfection"] = "enabled (boolean): set the global automatic disinfection switch. Read back with query group disinfection.";
            actions["duplicant_default_priority"] = "choreGroup,priority 0..5: set the native per-colony default personal priority used for new duplicants";
            actions["duplicant_default_diet"] = "tag,permitted (boolean): set whether new duplicants may consume a discovered food or medicine";
            actions["door_default_permission"] = "world,x,y,optional layer,tag,permission: set the target door default for Both,GoLeft,GoRight or Neither";
            actions["recipe_order"] = "world,x,y,recipeId,count, optional layer: set native production queue. Inspect recipe_orders first.";
            actions["stock_setting"] = "world,x,y, optional layer,id,addTags,removeTags,capacityKg,onlyFetchMarkedItems: adjust a storage via native controls";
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
                groups = new[] { "blueprint","oxygen_report","farm","plant_seeds","crop_meter","pickup_stacks","room","machine","difficulty","sandbox", "sandbox_sample", "sandbox_entities", "status", "view", "cells", "layers", "pipes", "elements", "building_defs", "recipes", "technologies", "notifications", "power", "build_check", "survey", "facility", "crew", "crew_skills", "consumable_rules", "food_access", "navigation", "mop_status", "disinfection", "duplicant_defaults", "door_settings", "device_settings", "production_meter", "conduit_meter", "recipe_orders", "stock_settings", "mods", "mod_data" }
                    .Concat(EntityData.GROUPS).Concat(SystemData.GROUPS),
                actions, providers = OniDataProviders.Names(),
                query = "group, optional offset (0), limit (50, max 200) for paged groups. cells/layers/pipes: global x,y and optional width,height (max 256 cells); power: x,y; build_check: x,y,world,prefab, optional orientation; blueprint: prefab, optional orientation (rotated offsets and ports, cost, power and layer). consumable_rules: prefab, optional world. If inventoryReady=false, stock and material checks are pending the game inventory scan; oxygen_report: previous/current kg; survey: optional x,y,width,height,element; facility: x,y,world; crew, difficulty, disinfection, duplicant_defaults: no additional parameters; farm,room,machine: world,x,y; door_settings and device_settings: required world,x,y, optional layer, no offset/limit; plant_seeds: optional world,seed,offset,limit; pickup_stacks: optional world,prefab,offset,limit; crop_meter: optional world,offset,limit; sandbox: no args, sandbox_sample: world,x,y, sandbox_entities: search,offset,limit. Sandbox writes require enabled+paused, optional session from sandbox; mod_data: provider. Entity groups allow id, resources/world_resources allow tag to read amount.",
                coordinates = "Global grid, origin bottom left; world id in world. Temperatures K, mass kg.",
                limits = new { batch = 16, watches = 16, events = 256, receipts = 128 }
            });
        }

        /// <summary>当前时钟、速度、活动世界和网格。</summary>
        private static JObject StatusData()
        {
            var clock = GameClock.Instance;
            var speed = SpeedControlScreen.Instance;
            return JObject.FromObject(new {
                sandboxEnabled = SandboxCommands.Enabled, inventoryReady = SystemData.InventoryReady, cycle = GameUtil.GetCurrentCycle(), cycleFraction = clock.GetCurrentCycleAsPercentage(),
                cycleSeconds = clock.GetTimeSinceStartOfCycle(), night = clock.IsNighttime(),
                timeSeconds = clock.GetTimeAsDouble(), duplicants = Components.LiveMinionIdentities.Count,
                width = Grid.WidthInCells, height = Grid.HeightInCells, activeWorld = ClusterManager.Instance.activeWorldId,
                paused = speed.IsPaused, speed = speed.GetSpeed() + 1, focused = Application.isFocused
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
                case "farm": return Farm.Read(query);
                case "plant_seeds": return Farm.Seeds(query);
                case "pickup_stacks": return PickupStacks.Read(query);
                case "crop_meter": return CropMeter.Read(query);
                case "machine": return RoomAnalysis.Machine(query);
                case "room": return RoomAnalysis.Room(query);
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
                case "crew_skills": return CrewSkills.Read(query);
                case "food_access": return FoodAccess.Read(query);
                case "consumable_rules": return ConsumableRules.Read(query);
                case "navigation": return Survey.Navigation(query);
                case "mop_status": return MopOrders.Read(query);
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
                        generatedW = circuits.GetWattsGeneratedByCircuit(circuit),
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
            if (entity) Only(query, "group", "offset", "limit", "id");
            else if (resource) Only(query, "group", "offset", "limit", "tag");
            else Only(query, "group", "offset", "limit");
            int offset = Int(query, "offset", 0, 10000000, 0);
            int limit = Int(query, "limit", 1, 200, 50);
            if (entity) return EntityData.Read(group, offset, limit,
                query["id"] == null ? (int?)null : Int(query, "id", 0, int.MaxValue));
            if (resource && query["tag"] != null) return SystemData.Resource(Text(query, "tag"), group == "world_resources");
            if (SystemData.GROUPS.Contains(group)) return SystemData.Read(group, offset, limit);
            switch (group)
            {
                case "notifications":
                    var messages = (List<Notification>)HarmonyLib.AccessTools.Field(typeof(NotificationManager), "notifications")
                        .GetValue(NotificationManager.Instance);
                    return Page(messages, offset, limit, n => new { title = n.titleText, type = n.Type.ToString(), gameTime = n.GameTime });
                case "technologies": return Page(Db.Get().Techs.resources, offset, limit, t => new {
                    techId = t.Id, name = t.Name, complete = t.IsComplete(), prerequisites = t.requiredTech.Select(r => r.Id),
                    unlocks = t.unlockedItemIDs, costs = t.costsByResearchTypeID
                });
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
                    id = e.id.ToString(), e.name, state = e.state.ToString(), e.hardness, e.specificHeatCapacity,
                    e.thermalConductivity, lowK = e.lowTemp, highK = e.highTemp,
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
        private static object Pipe(ConduitFlow flow, int cell)
        {
            if (flow == null || !flow.HasConduit(cell)) return null;
            var c = flow.GetContents(cell);
            return new { element = c.element.ToString(), massKg = c.mass, temperatureK = c.temperature, c.diseaseIdx, c.diseaseCount };
        }

        /// <summary>按从左至右、从下至上读取全局网格。未探明格不返回内部数据。</summary>
        private static JObject Region(string group, JObject query)
        {
            Only(query, "group", "x", "y", "width", "height");
            int left = Int(query, "x", 0, Grid.WidthInCells - 1);
            int bottom = Int(query, "y", 0, Grid.HeightInCells - 1);
            int width = Int(query, "width", 1, Grid.WidthInCells - left, 1);
            int height = Int(query, "height", 1, Grid.HeightInCells - bottom, 1);
            if (width * height > 256) throw new ArgumentException("Region exceeds 256 cells");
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
                    row["foundation"] = Grid.Foundation[cell];
                    row["buriedMarker"] = BuriedMarkers.HasMarker(cell);
                    row["light"] = Grid.LightIntensity[cell];
                    row["decor"] = Grid.Decor[cell];
                    row["radiation"] = Grid.Radiation[cell];
                    row["diseaseIdx"] = Grid.DiseaseIdx[cell];
                    row["diseaseCount"] = Grid.DiseaseCount[cell];
                    row["sunlight"] = Grid.ExposedToSunlight[cell];
                }
                else if (group == "layers")
                {
                    var objects = new JObject();
                    for (int i = 0; i < (int)ObjectLayer.NumLayers; i++)
                    {
                        var go = Grid.Objects[cell, i];
                        if (go == null) continue;
                        var prefab = go.GetComponent<KPrefabID>();
                        var utility = go.GetComponent<KAnimGraphTileVisualizer>();
                        objects[((ObjectLayer)i).ToString()] = JObject.FromObject(new {
                            id = prefab == null ? go.GetInstanceID() : prefab.InstanceID,
                            prefab = prefab == null ? go.name : prefab.PrefabTag.Name
                        });
                        if (utility != null)
                        {
                            var layer = objects[((ObjectLayer)i).ToString()];
                            layer["connections"] = (int)utility.Connections;
                            var planned = SandboxBuild.PlannedMask(utility, cell);
                            if (planned != utility.Connections) layer["plannedConnections"] = (int)planned;
                        }
                    }
                    row["layers"] = objects;
                }
                else row["pipes"] = JObject.FromObject(new {
                    gas = Pipe(Game.Instance.gasConduitFlow, cell), liquid = Pipe(Game.Instance.liquidConduitFlow, cell)
                });
            }
            return new JObject { ["total"] = rows.Count, ["items"] = rows };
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
                case "compost_food": return PickupStacks.CompostFood(args);
                case "diet": return ConsumableRules.Apply(args);
                case "connect":
                    int from = Target(args);
                    if (Int(args,"world",0,254) != Grid.WorldIdx[from] || Grid.WorldIdx[from] != ClusterManager.Instance.activeWorldId)
                        throw new ArgumentException("Expected active world");
                    return SandboxBuild.Connect(args, from);
                case "rename": case "schedule": case "work_priority": return Crew.Execute(action, args);
                case "learn_skill": return CrewSkills.Learn(args);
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
                        if ((int)HarmonyLib.AccessTools.Field(typeof(SpeedControlScreen),"pauseCount").GetValue(speed)!=1)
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
