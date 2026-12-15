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
            record["ports"] = Ports(building);
            JObject settings = Settings(gameObject);
            if (settings.HasValues) record["settings"] = settings;

            if (includeMatter && kind == KIND_PIPE) AddConduitContents(record, layer, queriedCell);
            if (includeMatter) AddStoredContents(record, gameObject);
            return record;
        }

        /// <summary>列出建筑定义提供的电力、管线和逻辑端口相对偏移。</summary>
        private static JArray Ports(Building building)
        {
            var ports = new JArray();
            GameObject gameObject = building.gameObject;
            if (building.Def.RequiresPowerInput)
                AddPort(ports, building.Def.PowerInputOffset, building.Orientation, "power", "input");
            if (building.Def.RequiresPowerOutput)
                AddPort(ports, building.Def.PowerOutputOffset, building.Orientation, "power", "output");
            if (building.Def.InputConduitType != ConduitType.None)
                AddPort(ports, building.Def.UtilityInputOffset, building.Orientation, building.Def.InputConduitType.ToString(), "input");
            if (building.Def.OutputConduitType != ConduitType.None)
                AddPort(ports, building.Def.UtilityOutputOffset, building.Orientation, building.Def.OutputConduitType.ToString(), "output");

            // 过滤器等设备的第二个出口与常规出口不能合并。
            var inputs=gameObject.GetComponents<ISecondaryInput>();
            var outputs=gameObject.GetComponents<ISecondaryOutput>();
            for (var medium=ConduitType.Gas; medium<ConduitType.MAX; medium++)
            {
                foreach (var input in inputs)
                    if (input.HasSecondaryConduitType(medium))
                        AddPort(ports,input.GetSecondaryConduitOffset(medium),building.Orientation,medium.ToString(),"secondaryInput");
                foreach (var output in outputs)
                    if (output.HasSecondaryConduitType(medium))
                        AddPort(ports,output.GetSecondaryConduitOffset(medium),building.Orientation,medium.ToString(),"secondaryOutput");
            }

            bool reliable;
            CellOffset[][] logic = BuildOrientation.LogicPortOffsets(building.Def, out reliable);
            string[] directions = { "input", "output", "control" };
            for (int group = 0; group < logic.Length; group++)
                foreach (CellOffset offset in logic[group])
                    AddPort(ports, offset, building.Orientation, "logic", directions[group]);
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
            BatterySmart battery = gameObject.GetComponent<BatterySmart>();
            if (battery != null)
            {
                settings["activateAtOrBelowPercent"] = battery.DeactivateValue;
                settings["deactivateAtOrAbovePercent"] = battery.ActivateValue;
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
                var solidContents = solidFlow.GetContents(cell);
                Pickupable item = solidFlow.GetPickupable(solidContents.pickupableHandle);
                PrimaryElement primary = item == null ? null : item.GetComponent<PrimaryElement>();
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
