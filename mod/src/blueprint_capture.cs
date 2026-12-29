using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>从当前活动世界的已揭示格采集可重建蓝图数据。</summary>
    internal static class BlueprintCapture
    {
        private const string KIND_BUILDING = "building";
        private const string KIND_WALL = "wall";
        private const string KIND_PIPE = "pipe";
        private const string KIND_WIRE = "wire";
        private const string KIND_MATTER = "matter";

        /// <summary>读取一个已揭示活动世界格中的建筑、线路、管道和原位物质。</summary>
        internal static IEnumerable<JObject> Read(int cell, HashSet<string> kinds)
        {
            if (kinds == null) throw new ArgumentNullException(nameof(kinds));
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsValidCell(cell) ||
                Grid.WorldIdx[cell] != ClusterManager.Instance.activeWorldId || !Grid.IsVisible(cell))
                throw new ArgumentException("Expected a visible cell in the active world", nameof(cell));

            var result = new List<JObject>();
            var seen = new HashSet<GameObject>();
            int world = ClusterManager.Instance.activeWorldId;

            for (int index = 0; index < (int)ObjectLayer.NumLayers; index++)
            {
                GameObject gameObject = Grid.Objects[cell, index];
                if (gameObject == null || seen.Contains(gameObject)) continue;
                Building building = gameObject.GetComponent<Building>();
                if (building == null || building.Def == null) continue;
                // Grid.Objects can expose a single building through several placement layers.
                // Its definition layer is authoritative for classification and serialization.
                ObjectLayer layer = building.Def.ObjectLayer;
                string kind = KindFor(layer);
                if (kind == null || (!kinds.Contains(kind) && !kinds.Contains(KIND_MATTER))) continue;
                seen.Add(gameObject);
                int anchor = building.GetCell();
                if (!Grid.IsWorldValidCell(anchor) || Grid.WorldIdx[anchor] != world) continue;
                result.Add(BuildingRecord(gameObject, building, anchor, cell, kind, layer, kinds.Contains(KIND_MATTER)));
            }

            // A foundation tile masks the native solid cell beneath it; omit that substrate.
            // Vacuum remains a useful explicit zero-mass cell in a captured region.
            if (kinds.Contains(KIND_MATTER) && !Grid.Foundation[cell] &&
                (Grid.Mass[cell] > 0f || Grid.Element[cell].id == SimHashes.Vacuum))
                result.Add(MatterRecord(cell));

            return result;
        }

        /// <summary>将原生对象层归入蓝图类别；只包含建筑层，不会采集拾取物、植物或生物。</summary>
        internal static string KindFor(ObjectLayer layer)
        {
            switch (layer)
            {
                case ObjectLayer.Backwall:
                case ObjectLayer.ReplacementBackwall:
                    return KIND_WALL;
                case ObjectLayer.GasConduit:
                case ObjectLayer.GasConduitTile:
                case ObjectLayer.ReplacementGasConduit:
                case ObjectLayer.GasConduitConnection:
                case ObjectLayer.LiquidConduit:
                case ObjectLayer.LiquidConduitTile:
                case ObjectLayer.ReplacementLiquidConduit:
                case ObjectLayer.LiquidConduitConnection:
                case ObjectLayer.SolidConduit:
                case ObjectLayer.SolidConduitTile:
                case ObjectLayer.ReplacementSolidConduit:
                case ObjectLayer.SolidConduitConnection:
                case ObjectLayer.TravelTube:
                case ObjectLayer.TravelTubeTile:
                case ObjectLayer.ReplacementTravelTube:
                case ObjectLayer.TravelTubeConnection:
                    return KIND_PIPE;
                case ObjectLayer.Wire:
                case ObjectLayer.WireTile:
                case ObjectLayer.ReplacementWire:
                case ObjectLayer.WireConnectors:
                case ObjectLayer.LogicWire:
                case ObjectLayer.LogicWireTile:
                case ObjectLayer.ReplacementLogicWire:
                    return KIND_WIRE;
                case ObjectLayer.Building:
                case ObjectLayer.FoundationTile:
                case ObjectLayer.PlasticTile:
                case ObjectLayer.ReplacementTile:
                case ObjectLayer.LadderTile:
                case ObjectLayer.ReplacementLadder:
                case ObjectLayer.LogicGate:
                case ObjectLayer.AttachableBuilding:
                case ObjectLayer.Gantry:
                    return KIND_BUILDING;
                default:
                    return null;
            }
        }

        /// <summary>生成一座建筑的稳定锚点、旋转占地、材料和可用设备设置。</summary>
        private static JObject BuildingRecord(GameObject gameObject, Building building, int anchor, int queriedCell, string kind, ObjectLayer layer, bool includeMatter)
        {
            Grid.CellToXY(anchor, out int x, out int y);
            Orientation orientation = building.Orientation;
            JArray footprint = new JArray();
            foreach (CellOffset offset in building.Def.PlacementOffsets)
            {
                CellOffset rotated = Rotatable.GetRotatedCellOffset(offset, orientation);
                footprint.Add(new JArray(rotated.x, rotated.y));
            }

            var materials = new List<string>();
            Constructable constructable = gameObject.GetComponent<Constructable>();
            if (constructable != null && constructable.SelectedElementsTags != null)
                materials.AddRange(constructable.SelectedElementsTags.Where(tag => !string.IsNullOrEmpty(tag.Name)).Select(tag => tag.Name));
            else if (gameObject.GetComponent<Deconstructable>()?.constructionElements is Tag[] tags && tags.Length>0)
                materials.AddRange(tags.Where(tag=>!string.IsNullOrEmpty(tag.Name)).Select(tag=>tag.Name));
            else
            {
                PrimaryElement primary = gameObject.GetComponent<PrimaryElement>();
                if (primary != null && primary.Element != null) materials.Add(primary.ElementID.ToString());
            }

            var record = new JObject
            {
                ["kind"] = kind,
                ["x"] = x,
                ["y"] = y,
                ["prefab"] = building.Def.PrefabID,
                ["layer"] = layer.ToString(),
                ["orientation"] = orientation.ToString(),
                ["materials"] = new JArray(materials),
                ["footprint"] = footprint,
                ["state"] = gameObject.GetComponent<BuildingUnderConstruction>() == null ? "complete" : "planned"
            };

            KAnimGraphTileVisualizer visualizer = gameObject.GetComponent<KAnimGraphTileVisualizer>();
            if (visualizer != null) record["connections"] = (int)visualizer.Connections;
            record["ports"] = Ports(building.Def, gameObject, building.Orientation);
            JObject settings = Settings(gameObject);
            if (settings.HasValues) record["settings"] = settings;

            if (includeMatter && kind == KIND_PIPE) AddConduitContents(record, layer, queriedCell);
            if (includeMatter) AddStoredContents(record, gameObject);
            return record;
        }

        /// <summary>按建筑定义、原生完整态组件和指定朝向查询电力、管线与逻辑端口；不修改定义或实例。</summary>
        internal static JArray Ports(BuildingDef def, GameObject portSource, Orientation orientation)
        {
            if (def == null) throw new ArgumentNullException(nameof(def));
            var ports = new JArray();
            if (def.RequiresPowerInput)
                AddPort(ports, def.PowerInputOffset, orientation, "power", "input");
            if (def.RequiresPowerOutput)
                AddPort(ports, def.PowerOutputOffset, orientation, "power", "output");
            if (def.InputConduitType != ConduitType.None)
                AddPort(ports, def.UtilityInputOffset, orientation, def.InputConduitType.ToString(), "input");
            if (def.OutputConduitType != ConduitType.None)
                AddPort(ports, def.UtilityOutputOffset, orientation, def.OutputConduitType.ToString(), "output");

            // 过滤器等设备的第二个出口与常规出口不能合并。
            var inputs=portSource == null ? Array.Empty<ISecondaryInput>() : portSource.GetComponents<ISecondaryInput>();
            var outputs=portSource == null ? Array.Empty<ISecondaryOutput>() : portSource.GetComponents<ISecondaryOutput>();
            for (var medium=ConduitType.Gas; medium<ConduitType.MAX; medium++)
            {
                foreach (var input in inputs)
                    if (input.HasSecondaryConduitType(medium))
                        AddPort(ports,input.GetSecondaryConduitOffset(medium),orientation,medium.ToString(),"secondaryInput");
                foreach (var output in outputs)
                    if (output.HasSecondaryConduitType(medium))
                        AddPort(ports,output.GetSecondaryConduitOffset(medium),orientation,medium.ToString(),"secondaryOutput");
            }

            CellOffset[][] logic = BuildOrientation.LogicPortOffsets(def, out _);
            string[] directions = { "input", "output", "control" };
            for (int group = 0; group < logic.Length; group++)
                foreach (CellOffset offset in logic[group])
                    AddPort(ports, offset, orientation, "logic", directions[group]);
            return ports;
        }

        /// <summary>序列化单个端口的位置、介质和方向。</summary>
        private static void AddPort(JArray ports, CellOffset offset, Orientation orientation, string medium, string direction)
        {
            CellOffset rotated = Rotatable.GetRotatedCellOffset(offset, orientation);
            ports.Add(new JObject { ["x"] = rotated.x, ["y"] = rotated.y, ["medium"] = medium, ["direction"] = direction });
        }

        /// <summary>采集常用过滤器、阈值、设备开关和优先级配置。</summary>
        private static JObject Settings(GameObject gameObject)
        {
            var settings = new JObject();
            var ice = gameObject.GetComponent<IceMachine>();
            if (ice != null) settings["iceProduct"] = ice.GetSelectedOption().Name;
            Filterable filter = gameObject.GetComponent<Filterable>();
            if (filter != null)
                settings["filterElement"] = filter.SelectedTag == GameTags.Void ? (JToken)JValue.CreateNull() : new JValue(filter.SelectedTag.Name);

            LogicPressureSensor pressure = gameObject.GetComponent<LogicPressureSensor>();
            if (pressure != null)
            {
                settings["thresholdKg"] = pressure.Threshold;
                settings["activateAboveThreshold"] = pressure.ActivateAboveThreshold;
            }
            LogicTemperatureSensor temperature = gameObject.GetComponent<LogicTemperatureSensor>();
            if (temperature != null)
            {
                settings["thresholdKelvin"] = temperature.Threshold;
                settings["activateAboveThreshold"] = temperature.ActivateAboveThreshold;
            }
            var range = DeviceSettings.PercentTarget(gameObject);
            if (range != null)
            {
                settings["activateAtOrBelowPercent"] = range.DeactivateValue;
                settings["deactivateAtOrAbovePercent"] = range.ActivateValue;
            }
            Prioritizable priority = gameObject.GetComponent<Prioritizable>();
            if (priority != null && priority.IsPrioritizable()) settings["priority"] = priority.GetMasterPriority().priority_value;
            BuildingEnabledButton enabled = gameObject.GetComponent<BuildingEnabledButton>();
            if (enabled != null) settings["enabled"] = enabled.IsEnabled;
            return settings;
        }

        /// <summary>在管线层读取当前气体、液体或固体运输包。</summary>
        private static void AddConduitContents(JObject record, ObjectLayer layer, int cell)
        {
            ConduitFlow flow = null;
            if (layer == ObjectLayer.GasConduit || layer == ObjectLayer.GasConduitTile || layer == ObjectLayer.ReplacementGasConduit)
                flow = Game.Instance == null ? null : Game.Instance.gasConduitFlow;
            else if (layer == ObjectLayer.LiquidConduit || layer == ObjectLayer.LiquidConduitTile || layer == ObjectLayer.ReplacementLiquidConduit)
                flow = Game.Instance == null ? null : Game.Instance.liquidConduitFlow;
            else if (layer == ObjectLayer.SolidConduit || layer == ObjectLayer.SolidConduitTile || layer == ObjectLayer.ReplacementSolidConduit)
            {
                SolidConduitFlow solidFlow = Game.Instance == null ? null : Game.Instance.solidConduitFlow;
                if (solidFlow == null || !solidFlow.HasConduit(cell)) return;
                PrimaryElement primary = ReplayGame.SolidCargo(solidFlow, cell);
                if (primary != null && primary.Mass > 0f)
                    record["contents"] = new JArray(new JObject { ["element"] = primary.ElementID.ToString(), ["massKg"] = primary.Mass, ["temperatureK"] = primary.Temperature });
                return;
            }
            if (flow == null || !flow.HasConduit(cell)) return;
            var contents = flow.GetContents(cell);
            if (contents.mass <= 0f) return;
            record["contents"] = new JArray(new JObject
            {
                ["element"] = contents.element.ToString(),
                ["massKg"] = contents.mass,
                ["temperatureK"] = contents.temperature
            });
        }

        /// <summary>附加设备存储槽内已有物质，供蓝图快照保留当前库存信息。</summary>
        private static void AddStoredContents(JObject record, GameObject gameObject)
        {
            JArray contents = record["contents"] as JArray ?? new JArray();
            foreach (Storage storage in gameObject.GetComponents<Storage>())
                foreach (GameObject item in storage.items)
                {
                    if (item == null) continue;
                    PrimaryElement element = item.GetComponent<PrimaryElement>();
                    if (element == null || element.Mass <= 0f) continue;
                    contents.Add(new JObject
                    {
                        ["element"] = element.ElementID.ToString(),
                        ["massKg"] = element.Mass,
                        ["temperatureK"] = element.Temperature
                    });
                }
            if (contents.Count > 0) record["contents"] = contents;
        }

        /// <summary>序列化当前格的原位物质及非零菌落数据。</summary>
        private static JObject MatterRecord(int cell)
        {
            Grid.CellToXY(cell, out int x, out int y);
            Element element = Grid.Element[cell];
            var record = new JObject
            {
                ["kind"] = KIND_MATTER,
                ["x"] = x,
                ["y"] = y,
                ["element"] = element.id.ToString(),
                ["massKg"] = Grid.Mass[cell],
                ["temperatureK"] = Grid.Temperature[cell]
            };
            int diseaseCount = Grid.DiseaseCount[cell];
            if (diseaseCount > 0)
            {
                byte diseaseIndex = Grid.DiseaseIdx[cell];
                var diseases = Db.Get().Diseases.resources;
                if (diseaseIndex < diseases.Count && diseases[diseaseIndex] != null)
                    record["disease"] = diseases[diseaseIndex].Id;
                record["diseaseCount"] = diseaseCount;
            }
            return record;
        }
    }
}
