using System;
using System.Collections.Generic;
using System.Linq;
using Klei.AI;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>查询与调整已探索世界中已完工设备的原生参数。</summary>
    internal static class DeviceSettings
    {
        private const string GROUP_ID = "device_settings";
        private const string SETTING_FILTER_ELEMENT = "filterElementId";
        private const string SETTING_VALVE_FLOW = "flowKgPerSecond";
        private const string SETTING_THRESHOLD_KG = "thresholdKg";
        private const string SETTING_THRESHOLD_KELVIN = "thresholdKelvin";
        private const string SETTING_THRESHOLD_DIRECTION = "activateAboveThreshold";
        private const string SETTING_BATTERY_ACTIVATE = "activateAtOrBelowPercent";
        private const string SETTING_BATTERY_DEACTIVATE = "deactivateAtOrAbovePercent";

        /// <summary>读取可见活动世界中指定设备的支持参数和原生取值范围。</summary>
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "world", "x", "y", "layer");
            if (McpInput.Text(query, "group") != GROUP_ID) throw new ArgumentException("group must be " + GROUP_ID);
            return Snapshot(FindTarget(query));
        }

        /// <summary>通过白名单字段修改设备，并返回设备接口实际回读状态。</summary>
        internal static JObject Set(JObject args)
        {
            McpInput.Only(args, "world", "x", "y", "layer", SETTING_FILTER_ELEMENT, SETTING_VALVE_FLOW,
                SETTING_THRESHOLD_KG, SETTING_THRESHOLD_KELVIN, SETTING_THRESHOLD_DIRECTION,
                SETTING_BATTERY_ACTIVATE, SETTING_BATTERY_DEACTIVATE);
            DeviceTarget target = FindTarget(args);
            int fieldCount = args.Properties().Count(property => property.Name != "world" && property.Name != "x" && property.Name != "y" && property.Name != "layer");
            if (fieldCount == 0) throw new ArgumentException("Specify one or more supported device setting fields");

            if (Has(args, SETTING_FILTER_ELEMENT))
            {
                if (fieldCount != 1) throw new ArgumentException("filterElementId cannot be combined with other settings");
                SetFilterElement(target, McpInput.Text(args, SETTING_FILTER_ELEMENT));
            }
            else if (Has(args, SETTING_VALVE_FLOW))
            {
                if (fieldCount != 1) throw new ArgumentException("flowKgPerSecond cannot be combined with other settings");
                SetValveFlow(target, Number(args, SETTING_VALVE_FLOW));
            }
            else if (Has(args, SETTING_THRESHOLD_KG) || Has(args, SETTING_THRESHOLD_KELVIN) || Has(args, SETTING_THRESHOLD_DIRECTION))
            {
                EnsureSettingFields(args, SETTING_THRESHOLD_KG, SETTING_THRESHOLD_KELVIN, SETTING_THRESHOLD_DIRECTION);
                SetSensor(target, args);
            }
            else if (Has(args, SETTING_BATTERY_ACTIVATE) || Has(args, SETTING_BATTERY_DEACTIVATE))
            {
                EnsureSettingFields(args, SETTING_BATTERY_ACTIVATE, SETTING_BATTERY_DEACTIVATE);
                SetBatteryRange(target, args);
            }
            else throw new ArgumentException("No recognized device setting field");

            JObject result = Snapshot(target);
            result["changed"] = true;
            return result;
        }

        /// <summary>解析并严格检查设备坐标、世界、图层和完工状态。</summary>
        private static DeviceTarget FindTarget(JObject args)
        {
            int world = McpInput.Int(args, "world", 0, 254);
            int x = McpInput.Int(args, "x", 0, Grid.WidthInCells - 1);
            int y = McpInput.Int(args, "y", 0, Grid.HeightInCells - 1);
            int cell = Grid.XYToCell(x, y);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || Grid.WorldIdx[cell] != world || world != ClusterManager.Instance.activeWorldId)
                throw new ArgumentException("Expected a visible cell in the active world");

            var candidates = new List<DeviceTarget>();
            if (args["layer"] != null)
            {
                ObjectLayer layer = ParseLayer(McpInput.Text(args, "layer"));
                AddCandidate(candidates, cell, layer);
            }
            else
            {
                for (int index = 0; index < (int)ObjectLayer.NumLayers; index++)
                    AddCandidate(candidates, cell, (ObjectLayer)index);
            }
            if (candidates.Count == 0) throw new ArgumentException("No supported completed device at the target cell");
            if (candidates.Count > 1) throw new ArgumentException("Multiple devices found; specify layer");
            return candidates[0];
        }

        /// <summary>将指定图层中的活动、已完工建筑加入候选。</summary>
        private static void AddCandidate(List<DeviceTarget> candidates, int cell, ObjectLayer layer)
        {
            GameObject gameObject = Grid.Objects[cell, (int)layer];
            if (gameObject == null || !gameObject.activeInHierarchy || gameObject.GetComponent<BuildingComplete>() == null ||
                gameObject.GetComponent<BuildingUnderConstruction>() != null || gameObject.GetComponent<Building>() == null) return;
            string kind = Kind(gameObject);
            if (kind == null) return;
            if (candidates.Any(item => item.GameObject == gameObject)) return;
            candidates.Add(new DeviceTarget(cell, layer, gameObject, kind));
        }

        /// <summary>仅识别已核实 UI 设置路径的过滤器、阀门、逻辑传感器和智能电池。</summary>
        private static string Kind(GameObject gameObject)
        {
            Filterable filter = gameObject.GetComponent<Filterable>();
            if (gameObject.GetComponent<ElementFilter>() != null && filter != null)
            {
                if (filter.filterElementState == Filterable.ElementState.Gas) return "gas_filter";
                if (filter.filterElementState == Filterable.ElementState.Liquid) return "liquid_filter";
            }
            Valve valve = gameObject.GetComponent<Valve>();
            ValveBase valveBase = gameObject.GetComponent<ValveBase>();
            if (valve != null && valveBase != null && (valveBase.conduitType == ConduitType.Gas || valveBase.conduitType == ConduitType.Liquid))
                return valveBase.conduitType == ConduitType.Gas ? "gas_valve" : "liquid_valve";
            LogicPressureSensor pressure = gameObject.GetComponent<LogicPressureSensor>();
            if (pressure != null && (pressure.desiredState == Element.State.Gas || pressure.desiredState == Element.State.Liquid))
                return pressure.desiredState == Element.State.Gas ? "gas_pressure_sensor" : "liquid_pressure_sensor";
            if (gameObject.GetComponent<LogicTemperatureSensor>() != null) return "temperature_sensor";
            if (gameObject.GetComponent<BatterySmart>() != null) return "smart_battery";
            return null;
        }

        /// <summary>将设备当前状态与原生范围转为标量 JSON。</summary>
        private static JObject Snapshot(DeviceTarget target)
        {
            KPrefabID prefab = target.GameObject.GetComponent<KPrefabID>();
            Grid.CellToXY(target.Cell, out int x, out int y);
            var result = new JObject
            {
                ["kind"] = target.Kind,
                ["id"] = prefab == null ? -1 : prefab.InstanceID,
                ["prefab"] = prefab == null ? target.GameObject.name : prefab.PrefabTag.Name,
                ["world"] = Grid.WorldIdx[target.Cell],
                ["cell"] = target.Cell,
                ["x"] = x,
                ["y"] = y,
                ["layer"] = target.Layer.ToString()
            };

            if (target.Kind == "gas_filter" || target.Kind == "liquid_filter")
            {
                Filterable filter = target.GameObject.GetComponent<Filterable>();
                result["filterElementId"] = filter.SelectedTag == GameTags.Void ? (JToken)JValue.CreateNull() : new JValue(filter.SelectedTag.Name);
                result["filterElementName"] = filter.SelectedTag == GameTags.Void ? (JToken)JValue.CreateNull() : new JValue(filter.SelectedTag.ProperName());
                result["filterElements"] = FilterOptions(filter);
            }
            else if (target.Kind == "gas_valve" || target.Kind == "liquid_valve")
            {
                Valve valve = target.GameObject.GetComponent<Valve>();
                ValveBase valveBase = target.GameObject.GetComponent<ValveBase>();
                result["flowKgPerSecond"] = valve.DesiredFlow;
                result["desiredFlowKgPerSecond"] = valve.DesiredFlow;
                result["currentFlowKgPerSecond"] = valveBase.CurrentFlow;
                result["minFlowKgPerSecond"] = 0f;
                result["maxFlowKgPerSecond"] = valve.MaxFlow;
            }
            else if (target.Kind == "gas_pressure_sensor" || target.Kind == "liquid_pressure_sensor")
            {
                LogicPressureSensor sensor = target.GameObject.GetComponent<LogicPressureSensor>();
                result["thresholdKg"] = sensor.Threshold;
                result["minThresholdKg"] = sensor.RangeMin;
                result["maxThresholdKg"] = sensor.RangeMax;
                result["activateAboveThreshold"] = sensor.ActivateAboveThreshold;
                result["thresholdUnit"] = "kg";
            }
            else if (target.Kind == "temperature_sensor")
            {
                LogicTemperatureSensor sensor = target.GameObject.GetComponent<LogicTemperatureSensor>();
                result["thresholdKelvin"] = sensor.Threshold;
                result["minThresholdKelvin"] = sensor.RangeMin;
                result["maxThresholdKelvin"] = sensor.RangeMax;
                result["activateAboveThreshold"] = sensor.ActivateAboveThreshold;
                result["thresholdUnit"] = "K";
            }
            else if (target.Kind == "smart_battery")
            {
                BatterySmart battery = target.GameObject.GetComponent<BatterySmart>();
                result["activateAtOrBelowPercent"] = battery.DeactivateValue;
                result["deactivateAtOrAbovePercent"] = battery.ActivateValue;
                result["minPercent"] = battery.MinValue;
                result["maxPercent"] = battery.MaxValue;
            }
            return result;
        }

        /// <summary>列出设备原生过滤器 UI 当前可选的气体或液体。</summary>
        private static JArray FilterOptions(Filterable filter)
        {
            var options = new HashSet<Tag>(filter.GetTagOptions().Values.SelectMany(tags => tags));
            return new JArray(ElementLoader.elements.Where(element => element != null && !element.disabled)
                .Where(element => element.IsGas && filter.filterElementState == Filterable.ElementState.Gas ||
                    element.IsLiquid && filter.filterElementState == Filterable.ElementState.Liquid)
                .Select(element => GameTagExtensions.Create(element.id))
                .Where(tag => options.Contains(tag))
                .Select(tag => new JObject { ["id"] = tag.Name, ["name"] = tag.ProperName() })
                .OrderBy(item => (string)item["id"], StringComparer.Ordinal));
        }

        /// <summary>用 Filterable.SelectedTag 原生 setter 设置 UI 可选元素。</summary>
        private static void SetFilterElement(DeviceTarget target, string elementId)
        {
            Filterable filter = target.GameObject.GetComponent<Filterable>();
            if (filter == null || target.GameObject.GetComponent<ElementFilter>() == null)
                throw new ArgumentException("Target device is not a gas or liquid element filter");
            Element element = ElementLoader.elements.FirstOrDefault(item => item != null && !item.disabled && item.id.ToString() == elementId &&
                (item.IsGas && filter.filterElementState == Filterable.ElementState.Gas || item.IsLiquid && filter.filterElementState == Filterable.ElementState.Liquid));
            if (element == null) throw new ArgumentException("Element is not selectable by this filter: " + elementId);
            Tag tag = GameTagExtensions.Create(element.id);
            if (!filter.GetTagOptions().Values.Any(options => options.Contains(tag))) throw new ArgumentException("Element is not present in the native filter options");
            filter.SelectedTag = tag;
            if (filter.SelectedTag != tag) throw new InvalidOperationException("Native filter selection did not persist");
        }

        /// <summary>按气/液阀门 UI 约束调用 ChangeFlow，并回读期望流量。</summary>
        private static void SetValveFlow(DeviceTarget target, float flow)
        {
            Valve valve = target.GameObject.GetComponent<Valve>();
            if (valve == null) throw new ArgumentException("Target device has no flow valve");
            if (flow < 0f || flow > valve.MaxFlow) throw new ArgumentOutOfRangeException(SETTING_VALVE_FLOW, "flow must be within 0..maxFlow kg/s");
            if (Math.Abs(flow * 10000f - Math.Round(flow * 10000f)) > 0.01f)
                throw new ArgumentOutOfRangeException(SETTING_VALVE_FLOW, "flow must use the native number field precision of 0.1 g/s");
            valve.ChangeFlow(flow);
            if (Math.Abs(valve.DesiredFlow - flow) > 0.00001f) throw new InvalidOperationException("Valve flow setting did not persist");
        }

        /// <summary>设置原生气/液压力或温度传感器阈值和上/下限触发方向。</summary>
        private static void SetSensor(DeviceTarget target, JObject args)
        {
            LogicPressureSensor pressure = target.GameObject.GetComponent<LogicPressureSensor>();
            LogicTemperatureSensor temperature = target.GameObject.GetComponent<LogicTemperatureSensor>();
            bool isTemperature = temperature != null;
            if (pressure == null && temperature == null) throw new ArgumentException("Target device is not a supported threshold sensor");
            string thresholdField = isTemperature ? SETTING_THRESHOLD_KELVIN : SETTING_THRESHOLD_KG;
            if (isTemperature && Has(args, SETTING_THRESHOLD_KG) || !isTemperature && Has(args, SETTING_THRESHOLD_KELVIN))
                throw new ArgumentException("Threshold field does not match target sensor units");
            int fieldCount = args.Properties().Count(property => property.Name != "world" && property.Name != "x" && property.Name != "y" && property.Name != "layer");
            if (fieldCount > (Has(args, thresholdField) ? 2 : 1)) throw new ArgumentException("Sensor settings cannot be combined with other device fields");
            if (!Has(args, thresholdField) && !Has(args, SETTING_THRESHOLD_DIRECTION)) throw new ArgumentException("Specify a sensor threshold or trigger direction");

            IThresholdSwitch sensor = (IThresholdSwitch)(isTemperature ? (object)temperature : pressure);
            if (Has(args, thresholdField))
            {
                float threshold = Number(args, thresholdField);
                if (threshold < sensor.RangeMin || threshold > sensor.RangeMax)
                    throw new ArgumentOutOfRangeException(thresholdField, "threshold must be within the native sensor range");
                sensor.Threshold = threshold;
            }
            if (Has(args, SETTING_THRESHOLD_DIRECTION)) sensor.ActivateAboveThreshold = Boolean(args, SETTING_THRESHOLD_DIRECTION);
            if (Has(args, thresholdField) && Math.Abs(sensor.Threshold - Number(args, thresholdField)) > 0.00001f)
                throw new InvalidOperationException("Sensor threshold did not persist");
        }

        /// <summary>用智能电池原生激活范围属性调整迟滞区间。</summary>
        private static void SetBatteryRange(DeviceTarget target, JObject args)
        {
            BatterySmart battery = target.GameObject.GetComponent<BatterySmart>();
            if (battery == null) throw new ArgumentException("Target device is not a smart battery");
            int fieldCount = args.Properties().Count(property => property.Name != "world" && property.Name != "x" && property.Name != "y" && property.Name != "layer");
            if (fieldCount > 2) throw new ArgumentException("Battery settings cannot be combined with other device fields");
            float currentLower = battery.DeactivateValue;
            float currentUpper = battery.ActivateValue;
            float lower = Has(args, SETTING_BATTERY_ACTIVATE) ? Number(args, SETTING_BATTERY_ACTIVATE) : currentLower;
            float upper = Has(args, SETTING_BATTERY_DEACTIVATE) ? Number(args, SETTING_BATTERY_DEACTIVATE) : currentUpper;
            if (lower < battery.MinValue || lower > battery.MaxValue || upper < battery.MinValue || upper > battery.MaxValue || lower > upper)
                throw new ArgumentOutOfRangeException("batteryRange", "activation and deactivation thresholds must be 0..100 with activation <= deactivation");
            if (lower != Math.Round(lower) || upper != Math.Round(upper))
                throw new ArgumentOutOfRangeException("batteryRange", "smart battery UI uses whole percentage values");

            // 两个原生属性各自会立即更新逻辑输出；先改不会造成反向迟滞的那一端。
            if (lower > currentUpper)
            {
                battery.ActivateValue = upper;
                battery.DeactivateValue = lower;
            }
            else
            {
                battery.DeactivateValue = lower;
                battery.ActivateValue = upper;
            }
            if (Math.Abs(battery.DeactivateValue - lower) > 0.001f || Math.Abs(battery.ActivateValue - upper) > 0.001f)
                throw new InvalidOperationException("Smart battery range did not persist");
        }

        /// <summary>解析 ObjectLayer 的精确枚举名称，拒绝别名和越界值。</summary>
        private static ObjectLayer ParseLayer(string value)
        {
            if (!Enum.TryParse(value, out ObjectLayer layer) || layer.ToString() != value || (int)layer < 0 || layer >= ObjectLayer.NumLayers)
                throw new ArgumentException("Invalid ObjectLayer: " + value);
            return layer;
        }

        /// <summary>读取明确字段是否存在。</summary>
        private static bool Has(JObject args, string key) => args.Property(key) != null;

        /// <summary>确保一类设备操作没有混入其他设备的设置字段。</summary>
        private static void EnsureSettingFields(JObject args, params string[] allowed)
        {
            var permitted = new HashSet<string>(allowed, StringComparer.Ordinal);
            foreach (JProperty property in args.Properties())
                if (property.Name != "world" && property.Name != "x" && property.Name != "y" && property.Name != "layer" && !permitted.Contains(property.Name))
                    throw new ArgumentException("Setting field does not match target operation: " + property.Name);
        }

        /// <summary>读取有限浮点数参数，不接受字符串、布尔值、NaN 或无穷大。</summary>
        private static float Number(JObject args, string key)
        {
            JToken token = args[key];
            if ((token == null) || (token.Type != JTokenType.Integer && token.Type != JTokenType.Float))
                throw new ArgumentException("Expected a finite number: " + key);
            float value = token.Value<float>();
            if (float.IsNaN(value) || float.IsInfinity(value)) throw new ArgumentException("Expected a finite number: " + key);
            return value;
        }

        /// <summary>读取严格布尔参数。</summary>
        private static bool Boolean(JObject args, string key)
        {
            if (args[key]?.Type != JTokenType.Boolean) throw new ArgumentException("Expected a boolean: " + key);
            return (bool)args[key];
        }

        /// <summary>记录已解析的目标坐标、图层和设备能力。</summary>
        private sealed class DeviceTarget
        {
            internal int Cell { get; }
            internal ObjectLayer Layer { get; }
            internal GameObject GameObject { get; }
            internal string Kind { get; }

            internal DeviceTarget(int cell, ObjectLayer layer, GameObject gameObject, string kind)
            {
                Cell = cell;
                Layer = layer;
                GameObject = gameObject;
                Kind = kind;
            }
        }
    }
}
