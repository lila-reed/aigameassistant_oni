using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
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
        private const string SETTING_THRESHOLD_COUNT = "thresholdCount";
        private const string SETTING_COUNT_CRITTERS = "countCritters";
        private const string SETTING_COUNT_EGGS = "countEggs";
        private const string SETTING_THRESHOLD_DIRECTION = "activateAboveThreshold";
        private const string SETTING_PERCENT_LOW = "activateAtOrBelowPercent";
        private const string SETTING_PERCENT_HIGH = "deactivateAtOrAbovePercent";
        private const string SETTING_WASH_DIRECTION = "washDirection";
        private const string SETTING_SIGNAL_GREEN = "signalGreen";
        private const string SETTING_DELAY = "delaySeconds";
        private const string SETTING_METER_LIMIT = "meterLimit";
        private const string SETTING_GREEN_SECONDS = "greenSeconds";
        private const string SETTING_RED_SECONDS = "redSeconds";
        private const string SETTING_TIMER_RESET = "resetTimer";
        private const string SETTING_ICE_PRODUCT = "iceProduct";
        private const string SETTING_REMOTE_DOCK = "remoteDock";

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
                SETTING_THRESHOLD_COUNT, SETTING_COUNT_CRITTERS, SETTING_COUNT_EGGS,
                SETTING_PERCENT_LOW, SETTING_PERCENT_HIGH, SETTING_WASH_DIRECTION, SETTING_SIGNAL_GREEN, SETTING_DELAY, SETTING_METER_LIMIT,
                SETTING_GREEN_SECONDS, SETTING_RED_SECONDS, SETTING_TIMER_RESET, SETTING_ICE_PRODUCT, SETTING_REMOTE_DOCK);
            DeviceTarget target = FindTarget(args);
            int fieldCount = args.Properties().Count(property => property.Name != "world" && property.Name != "x" && property.Name != "y" && property.Name != "layer");
            if (fieldCount == 0) throw new ArgumentException("Specify one or more supported device setting fields");

            if (Has(args, SETTING_REMOTE_DOCK))
            {
                EnsureSettingFields(args, SETTING_REMOTE_DOCK);
                if (target.Kind != "remote_controller") throw new ArgumentException("remoteDock requires a completed RemoteWorkTerminal");
                bool changed = RemoteWorkReport.Assign(target.GameObject, Grid.WorldIdx[target.Cell], args[SETTING_REMOTE_DOCK]);
                JObject state = Snapshot(target);
                state["changed"] = changed;
                return state;
            }
            if (Has(args, SETTING_ICE_PRODUCT))
            {
                if (target.Kind != "ice_maker") throw new ArgumentException("iceProduct requires a completed IceMachine");
                var maker = target.GameObject.GetComponent<IceMachine>();
                bool changed = ApplyIceProduct(args, IceProducts(), () => maker.GetSelectedOption().Name,
                    product => maker.OnOptionSelected(maker.GetOptions().Single(choice => choice.tag.Name == product)));
                JObject state = Snapshot(target);
                state["changed"] = changed;
                return state;
            }
            if (Has(args, SETTING_TIMER_RESET))
            {
                if (target.Kind != "timer") throw new ArgumentException("resetTimer requires a completed LogicTimerSensor");
                var timer = target.GameObject.GetComponent<LogicTimerSensor>();
                var speed = SpeedControlScreen.Instance;
                bool changed = ResetTimer(args, speed != null && speed.IsPaused, () => timer.IsSwitchedOn,
                    () => timer.timeElapsedInCurrentState, timer.ResetTimer);
                JObject state = Snapshot(target);
                state["changed"] = changed;
                return state;
            }
            if (target.Kind == "critter_count_sensor") return SetCritterCount(target, args);
            if (target.Kind == "timer" || Has(args, SETTING_GREEN_SECONDS) || Has(args, SETTING_RED_SECONDS))
            {
                if (target.Kind != "timer") throw new ArgumentException("Timer durations require a completed LogicTimerSensor");
                var timer = target.GameObject.GetComponent<LogicTimerSensor>();
                bool changed = ApplyTimerDurations(args, () => timer.onDuration, () => timer.offDuration,
                    (green, red) => { timer.onDuration = green; timer.offDuration = red; });
                JObject state = Snapshot(target);
                state["changed"] = changed;
                return state;
            }
            if (Has(args, SETTING_METER_LIMIT))
            {
                if (target.Kind != "liquid_meter" && target.Kind != "gas_meter" && target.Kind != "solid_meter")
                    throw new ArgumentException("meterLimit requires a completed liquid, gas or conveyor meter");
                var meter = target.GameObject.GetComponent<LimitValve>();
                bool changed = ApplyMeterLimit(args, meter.maxLimitKg, () => meter.Limit, value => meter.Limit = value);
                JObject state = Snapshot(target);
                state["changed"] = changed;
                return state;
            }
            if (Has(args, SETTING_DELAY))
            {
                var gate = GateControl(target.GameObject, target.Kind);
                if (gate == null) throw new ArgumentException("delaySeconds requires a completed FILTER or BUFFER gate");
                bool changed = ApplyGateDelay(args, gate.GetSliderMin(0), gate.GetSliderMax(0), gate.SliderDecimalPlaces(0),
                    () => gate.GetSliderValue(0), seconds => gate.SetSliderValue(seconds, 0));
                JObject state = Snapshot(target);
                state["changed"] = changed;
                return state;
            }
            if (Has(args, SETTING_SIGNAL_GREEN))
            {
                if (target.Kind != "logic_switch") throw new ArgumentException("signalGreen requires a completed LogicSwitch");
                var toggle = target.GameObject.GetComponent<LogicSwitch>();
                bool changed = ApplySwitchSignal(args, toggle.ToggledOn, toggle.ToggledByPlayer);
                JObject state = Snapshot(target);
                state["changed"] = changed;
                return state;
            }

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
            else if (Has(args, SETTING_PERCENT_LOW) || Has(args, SETTING_PERCENT_HIGH))
            {
                var device = PercentTarget(target.GameObject);
                if (device == null) throw new ArgumentException("Expected a smart battery, liquid reservoir or gas reservoir");
                bool changed = ApplyPercentRange(args, device.MinValue, device.MaxValue,
                    () => device.DeactivateValue, () => device.ActivateValue,
                    value => device.DeactivateValue = value, value => device.ActivateValue = value);
                JObject state = Snapshot(target);
                state["changed"] = changed;
                return state;
            }
            else if (Has(args, SETTING_WASH_DIRECTION))
            {
                if (fieldCount != 1) throw new ArgumentException("washDirection cannot be combined with other settings");
                SetWashDirection(target, McpInput.Text(args, SETTING_WASH_DIRECTION));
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

        /// <summary>按设备的实际组件与已经核实的玩家操作路径判断可设置的类型。</summary>
        private static string Kind(GameObject gameObject)
        {
            KPrefabID prefab = gameObject.GetComponent<KPrefabID>();
            string prefabId = prefab == null ? null : prefab.PrefabTag.Name;
            if (prefabId == "RemoteWorkTerminal" && gameObject.GetComponent<RemoteWorkTerminal>() != null) return "remote_controller";
            if (prefabId == "IceMachine" && gameObject.GetComponent<IceMachine>() != null) return "ice_maker";
            if (prefabId == "LogicCritterCountSensor" && gameObject.GetComponent<LogicCritterCountSensor>() != null)
                return "critter_count_sensor";
            if (prefabId == "LogicTimerSensor" && gameObject.GetComponent<LogicTimerSensor>() != null) return "timer";
            if (prefabId == "LogicSwitch" && gameObject.GetComponent<LogicSwitch>() != null) return "logic_switch";
            if (prefabId == "LogicGateFILTER" && gameObject.GetComponent<LogicGateFilter>() != null) return "filter_gate";
            if (prefabId == "LogicGateBUFFER" && gameObject.GetComponent<LogicGateBuffer>() != null) return "buffer_gate";
            if ((prefabId == "WashBasin" || prefabId == "WashSink") &&
                GetComponentByTypeName(gameObject, "HandSanitizer") != null && GetComponentByTypeName(gameObject, "DirectionControl") != null)
                return prefabId == "WashBasin" ? "wash_basin" : "wash_sink";
            Filterable filter = gameObject.GetComponent<Filterable>();
            if (filter != null)
            {
                string sensor = ElementSensorKind(prefabId, gameObject.GetComponent<LogicElementSensor>() != null,
                    filter.filterElementState == Filterable.ElementState.Gas, filter.filterElementState == Filterable.ElementState.Liquid);
                if (sensor != null) return sensor;
            }
            if (gameObject.GetComponent<ElementFilter>() != null && filter != null)
            {
                if (filter.filterElementState == Filterable.ElementState.Gas) return "gas_filter";
                if (filter.filterElementState == Filterable.ElementState.Liquid) return "liquid_filter";
            }
            if (gameObject.GetComponent<LimitValve>() is LimitValve meter)
            {
                if (prefabId == "LiquidLimitValve" && meter.conduitType == ConduitType.Liquid) return "liquid_meter";
                if (prefabId == "GasLimitValve" && meter.conduitType == ConduitType.Gas) return "gas_meter";
                if (prefabId == "SolidLimitValve" && meter.conduitType == ConduitType.Solid) return "solid_meter";
            }
            Valve valve = gameObject.GetComponent<Valve>();
            ValveBase valveBase = gameObject.GetComponent<ValveBase>();
            if (valve != null && valveBase != null && (valveBase.conduitType == ConduitType.Gas || valveBase.conduitType == ConduitType.Liquid))
                return valveBase.conduitType == ConduitType.Gas ? "gas_valve" : "liquid_valve";
            LogicPressureSensor pressure = gameObject.GetComponent<LogicPressureSensor>();
            if (pressure != null && (pressure.desiredState == Element.State.Gas || pressure.desiredState == Element.State.Liquid))
                return pressure.desiredState == Element.State.Gas ? "gas_pressure_sensor" : "liquid_pressure_sensor";
            string conduitTemperatureKind = ConduitTemperatureKind(prefabId, gameObject.GetComponent<ConduitTemperatureSensor>() != null);
            if (conduitTemperatureKind != null) return conduitTemperatureKind;
            if (gameObject.GetComponent<LogicTemperatureSensor>() != null) return "temperature_sensor";
            if (gameObject.GetComponent<BatterySmart>() != null) return "smart_battery";
            if ((prefabId == "LiquidReservoir" || prefabId == "GasReservoir") && PercentTarget(gameObject) != null)
                return prefabId == "LiquidReservoir" ? "liquid_reservoir" : "gas_reservoir";
            return null;
        }

        internal static string ElementSensorKind(string prefabId, bool hasNativeSensor, bool gasMenu, bool liquidMenu)
        {
            if (!hasNativeSensor || gasMenu == liquidMenu) return null;
            if (gasMenu && prefabId == "LogicElementSensorGas") return "gas_element_sensor";
            if (liquidMenu && prefabId == "LogicElementSensorLiquid") return "liquid_element_sensor";
            return null;
        }

        private static ISliderControl GateControl(GameObject gameObject, string kind)
        {
            if (kind == "filter_gate") return gameObject.GetComponent<LogicGateFilter>();
            if (kind == "buffer_gate") return gameObject.GetComponent<LogicGateBuffer>();
            return null;
        }

        // 对应原生面板复位。会立即发绿，只允许在暂停中单独调用，不隐含到时长设置里。
        internal static bool ResetTimer(JObject args, bool paused, Func<bool> green, Func<float> elapsed, System.Action reset)
        {
            EnsureSettingFields(args, SETTING_TIMER_RESET);
            if (!Boolean(args, SETTING_TIMER_RESET)) throw new ArgumentException("resetTimer requires true");
            if (!paused) throw new InvalidOperationException("Pause before restarting a timer");
            if (green() && elapsed() == 0f) return false;
            reset();
            if (!green() || elapsed() != 0f)
                throw new InvalidOperationException("Timer reset was not confirmed");
            return true;
        }

        // 与普通秒数模式一致。两项核完再一起写入，不发复位命令，不切换信号或显示单位。
        internal static bool ApplyTimerDurations(JObject args, Func<float> readGreen, Func<float> readRed,
            Action<float, float> write)
        {
            EnsureSettingFields(args, SETTING_GREEN_SECONDS, SETTING_RED_SECONDS);
            float Duration(string key)
            {
                float seconds = Number(args, key);
                double requested = args[key].Value<double>();
                if (requested < 0.1d || requested > 600d || Math.Round(requested, 1) != requested)
                    throw new ArgumentException(key + " must be 0.1..600 seconds with at most one decimal place");
                return seconds;
            }
            float green = Duration(SETTING_GREEN_SECONDS);
            float red = Duration(SETTING_RED_SECONDS);
            if (readGreen() == green && readRed() == red) return false;
            write(green, red);
            if (readGreen() != green || readRed() != red)
                throw new InvalidOperationException("Timer durations did not persist");
            return true;
        }

        // 原生数字框修改批量时只设置 Limit。保留 Amount 和复位信号，不触发 ResetAmount。
        internal static bool ApplyMeterLimit(JObject args, float max, Func<float> read, Action<float> write)
        {
            EnsureSettingFields(args, SETTING_METER_LIMIT);
            float value = Number(args, SETTING_METER_LIMIT);
            double requested = args[SETTING_METER_LIMIT].Value<double>();
            if (!(max > 0f) || float.IsInfinity(max) || requested < 0d || requested > max ||
                Math.Round(requested, 3) != requested)
                throw new ArgumentException("meterLimit must be within 0..maxMeterLimit with at most 3 decimal places");
            if (read() == value) return false;
            write(value);
            if (read() != value) throw new InvalidOperationException("Meter limit did not persist");
            return true;
        }

        internal static bool ApplyGateDelay(JObject args, float min, float max, int places,
            Func<float> read, System.Action<float> write)
        {
            EnsureSettingFields(args, SETTING_DELAY);
            float seconds = Number(args, SETTING_DELAY);
            if (places < 0 || places > 15 || !(seconds >= min && seconds <= max) ||
                !decimal.TryParse(args[SETTING_DELAY].ToString(Newtonsoft.Json.Formatting.None),
                    System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out decimal requested) ||
                decimal.Round(requested, places) != requested)
                throw new ArgumentException("delaySeconds must match the native slider range and decimal places");
            if (read() == seconds) return false;
            write(seconds);
            if (read() != seconds) throw new InvalidOperationException("Gate delay did not persist");
            return true;
        }

        /// <summary>气、液管和运输轨道使用同一个原生温度传感器组件。</summary>
        internal static string ConduitTemperatureKind(string prefabId, bool hasConduitTemperatureSensor)
        {
            if (!hasConduitTemperatureSensor) return null;
            if (prefabId == "LiquidConduitTemperatureSensor") return "liquid_conduit_temperature_sensor";
            if (prefabId == "GasConduitTemperatureSensor") return "gas_conduit_temperature_sensor";
            if (prefabId == "SolidConduitTemperatureSensor") return "solid_conduit_temperature_sensor";
            return null;
        }

        // 只读环境探头的原生采样值。管温探头的 CurrentValue 有写入 lastValue 的副作用。
        internal static void AddSensorReadings(GameObject go, JObject fields)
        {
            if (go.GetComponent<LogicTemperatureSensor>() is LogicTemperatureSensor ambient)
            {
                fields["sampleMeanKelvin"] = SensorMean(ambient.GetTemperature(), false);
                fields["outputGreen"] = ambient.IsSwitchedOn;
            }
            else if (go.GetComponent<LogicPressureSensor>() is LogicPressureSensor pressure)
            {
                fields["sampleMeanKg"] = SensorMean(pressure.CurrentValue, true);
                fields["outputGreen"] = pressure.IsSwitchedOn;
            }
            else if (go.GetComponent<ConduitTemperatureSensor>() is ConduitTemperatureSensor pipe)
                fields["outputGreen"] = pipe.IsSwitchedOn;
            else if (go.GetComponent<LogicElementSensor>() is LogicElementSensor element)
            {
                var operational = go.GetComponent<Operational>();
                if (operational != null) fields["outputGreen"] = element.IsSwitchedOn && operational.IsOperational;
            }
        }

        internal static JToken SensorMean(float value, bool allowZero)
        {
            return !float.IsNaN(value) && !float.IsInfinity(value) && (allowZero ? value >= 0f : value > 0f)
                ? new JValue(value) : JValue.CreateNull();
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

            AddSensorReadings(target.GameObject, result);
            if (target.Kind == "timer")
            {
                var timer = target.GameObject.GetComponent<LogicTimerSensor>();
                result.Merge(RoomAnalysis.TimerFields(timer.IsSwitchedOn, timer.onDuration, timer.offDuration,
                    timer.timeElapsedInCurrentState, timer.displayCyclesMode));
                result["minDurationSeconds"] = 0.1f;
                result["maxDurationSeconds"] = 600;
                result["decimalPlaces"] = 1;
            }
            else if (target.Kind == "remote_controller")
                RemoteWorkReport.Add(target.GameObject, Grid.WorldIdx[target.Cell], result);
            else if (target.Kind == "ice_maker")
            {
                result[SETTING_ICE_PRODUCT] = target.GameObject.GetComponent<IceMachine>().GetSelectedOption().Name;
                result["iceProducts"] = new JArray(IceProducts());
            }
            else if (target.Kind == "logic_switch")
                result[SETTING_SIGNAL_GREEN] = target.GameObject.GetComponent<LogicSwitch>().ToggledOn();
            else if (target.Kind == "filter_gate" || target.Kind == "buffer_gate")
            {
                var gate = GateControl(target.GameObject, target.Kind);
                result[SETTING_DELAY] = gate.GetSliderValue(0);
                result["minDelaySeconds"] = gate.GetSliderMin(0);
                result["maxDelaySeconds"] = gate.GetSliderMax(0);
                result["decimalPlaces"] = gate.SliderDecimalPlaces(0);
            }
            else if (target.Kind == "gas_filter" || target.Kind == "liquid_filter" ||
                     target.Kind == "gas_element_sensor" || target.Kind == "liquid_element_sensor")
            {
                Filterable filter = target.GameObject.GetComponent<Filterable>();
                result["filterElementId"] = filter.SelectedTag == GameTags.Void ? (JToken)JValue.CreateNull() : new JValue(filter.SelectedTag.Name);
                result["filterElementName"] = filter.SelectedTag == GameTags.Void ? (JToken)JValue.CreateNull() : new JValue(filter.SelectedTag.ProperName());
                result["filterElements"] = FilterOptions(filter);
            }
            else if (target.Kind == "liquid_meter" || target.Kind == "gas_meter" || target.Kind == "solid_meter")
            {
                var meter = target.GameObject.GetComponent<LimitValve>();
                result[SETTING_METER_LIMIT] = SensorMean(meter.Limit, true);
                result["maxMeterLimit"] = SensorMean(meter.maxLimitKg, false);
                result["meterAmount"] = SensorMean(meter.Amount, true);
                result["meterRemaining"] = SensorMean(meter.RemainingCapacity, true);
                result["meterDisplayUnits"] = meter.displayUnitsInsteadOfMass;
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
            else if (target.Kind == "critter_count_sensor")
            {
                var sensor = target.GameObject.GetComponent<LogicCritterCountSensor>();
                bool inRoom = Game.Instance?.roomProber?.GetRoomOfGameObject(target.GameObject) != null;
                result[SETTING_THRESHOLD_COUNT] = sensor.countThreshold;
                result["minThresholdCount"] = (int)sensor.RangeMin;
                result["maxThresholdCount"] = (int)sensor.RangeMax;
                result[SETTING_THRESHOLD_DIRECTION] = sensor.ActivateAboveThreshold;
                result[SETTING_COUNT_CRITTERS] = sensor.countCritters;
                result[SETTING_COUNT_EGGS] = sensor.countEggs;
                result["inRoom"] = inRoom;
                result["currentCount"] = inRoom ? new JValue(sensor.currentCount) : JValue.CreateNull();
                result["outputGreen"] = sensor.IsSwitchedOn;
                result["thresholdUnit"] = "count";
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
            else if (target.Kind == "temperature_sensor" || target.Kind == "liquid_conduit_temperature_sensor" ||
                target.Kind == "gas_conduit_temperature_sensor" || target.Kind == "solid_conduit_temperature_sensor")
            {
                IThresholdSwitch sensor = (IThresholdSwitch)(target.Kind == "temperature_sensor"
                    ? (object)target.GameObject.GetComponent<LogicTemperatureSensor>()
                    : target.GameObject.GetComponent<ConduitTemperatureSensor>());
                result["thresholdKelvin"] = sensor.Threshold;
                result["minThresholdKelvin"] = sensor.RangeMin;
                result["maxThresholdKelvin"] = sensor.RangeMax;
                result["activateAboveThreshold"] = sensor.ActivateAboveThreshold;
                result["thresholdUnit"] = "K";
            }
            else if (target.Kind == "smart_battery" || target.Kind == "liquid_reservoir" || target.Kind == "gas_reservoir")
            {
                var device = PercentTarget(target.GameObject);
                result[SETTING_PERCENT_LOW] = device.DeactivateValue;
                result[SETTING_PERCENT_HIGH] = device.ActivateValue;
                result["minPercent"] = device.MinValue;
                result["maxPercent"] = device.MaxValue;
                if (device is SmartReservoir reservoir)
                    result["fillPercent"] = reservoir.PercentFull * 100f;
            }
            else if (target.Kind == "wash_basin" || target.Kind == "wash_sink")
            {
                FieldInfo directionField = GetWashDirectionField(target.GameObject);
                object direction = directionField.GetValue(GetComponentByTypeName(target.GameObject, "DirectionControl"));
                result["washDirection"] = direction.ToString();
                result["washDirectionOptions"] = new JArray(Enum.GetNames(directionField.FieldType));
            }
            return result;
        }

        /// <summary>仅通过原生 DirectionControl 设置器调整 WashBasin 和 WashSink 的方向并精确回读。</summary>
        private static void SetWashDirection(DeviceTarget target, string value)
        {
            if (target.Kind != "wash_basin" && target.Kind != "wash_sink")
                throw new ArgumentException("washDirection is supported only by WashBasin and WashSink");
            GameObject gameObject = target.GameObject;
            object control = GetComponentByTypeName(gameObject, "DirectionControl");
            FieldInfo field = GetWashDirectionField(gameObject);
            object direction = ParseWashDirection(value, field.FieldType);
            MethodInfo setter = control.GetType().GetMethod("SetAllowedDirection", BindingFlags.Instance | BindingFlags.NonPublic);
            if (setter == null || setter.GetParameters().Length != 1 || setter.GetParameters()[0].ParameterType != field.FieldType)
                throw new InvalidOperationException("Native wash direction setter is unavailable");
            setter.Invoke(control, new[] { direction });
            if (!Equals(field.GetValue(control), direction)) throw new InvalidOperationException("Wash direction did not persist");
        }

        /// <summary>按运行时原生枚举解析洗手方向，只接受精确枚举名。</summary>
        internal static object ParseWashDirection(string value, Type enumType)
        {
            if (enumType == null || !enumType.IsEnum || value == null || !Enum.IsDefined(enumType, value))
                throw new ArgumentException("washDirection must be one of the native enum names");
            object parsed = Enum.Parse(enumType, value, false);
            if (!String.Equals(parsed.ToString(), value, StringComparison.Ordinal))
                throw new ArgumentException("washDirection must use an exact native enum name");
            return parsed;
        }

        private static FieldInfo GetWashDirectionField(GameObject gameObject)
        {
            object control = GetComponentByTypeName(gameObject, "DirectionControl");
            FieldInfo field = control?.GetType().GetField("allowedDirection", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
            if (field == null || !field.FieldType.IsEnum) throw new InvalidOperationException("Native wash direction field is unavailable");
            return field;
        }

        private static Component GetComponentByTypeName(GameObject gameObject, string typeName)
        {
            return gameObject.GetComponents<Component>().FirstOrDefault(component => component != null && component.GetType().Name == typeName);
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
            if (filter == null || (target.Kind != "gas_filter" && target.Kind != "liquid_filter" &&
                target.Kind != "gas_element_sensor" && target.Kind != "liquid_element_sensor"))
                throw new ArgumentException("Expected a gas or liquid filter or ambient element sensor");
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
            ConduitTemperatureSensor conduitTemperature = target.GameObject.GetComponent<ConduitTemperatureSensor>();
            bool isTemperature = temperature != null || conduitTemperature != null;
            if (pressure == null && temperature == null && conduitTemperature == null)
                throw new ArgumentException("Target device is not a supported threshold sensor");
            string thresholdField = isTemperature ? SETTING_THRESHOLD_KELVIN : SETTING_THRESHOLD_KG;
            if (isTemperature && Has(args, SETTING_THRESHOLD_KG) || !isTemperature && Has(args, SETTING_THRESHOLD_KELVIN))
                throw new ArgumentException("Threshold field does not match target sensor units");
            int fieldCount = args.Properties().Count(property => property.Name != "world" && property.Name != "x" && property.Name != "y" && property.Name != "layer");
            if (fieldCount > (Has(args, thresholdField) ? 2 : 1)) throw new ArgumentException("Sensor settings cannot be combined with other device fields");
            if (!Has(args, thresholdField) && !Has(args, SETTING_THRESHOLD_DIRECTION)) throw new ArgumentException("Specify a sensor threshold or trigger direction");

            IThresholdSwitch sensor = pressure != null ? (IThresholdSwitch)pressure : temperature != null
                ? (IThresholdSwitch)temperature : conduitTemperature;
            ApplyThresholdSettings(args, thresholdField, sensor.RangeMin, sensor.RangeMax,
                () => sensor.Threshold, value => sensor.Threshold = value,
                () => sensor.ActivateAboveThreshold, value => sensor.ActivateAboveThreshold = value);
        }

        /// <summary>先校验整组参数，再碰设备。原生侧栏的计数开关相互独立，允许两项同时关闭。</summary>
        internal static JObject CritterCountPlan(JObject args, int minimum, int maximum, int threshold,
            bool above, bool critters, bool eggs)
        {
            EnsureSettingFields(args, SETTING_THRESHOLD_COUNT, SETTING_THRESHOLD_DIRECTION, SETTING_COUNT_CRITTERS, SETTING_COUNT_EGGS);
            if (!Has(args, SETTING_THRESHOLD_COUNT) && !Has(args, SETTING_THRESHOLD_DIRECTION) &&
                !Has(args, SETTING_COUNT_CRITTERS) && !Has(args, SETTING_COUNT_EGGS))
                throw new ArgumentException("Specify a critter count, direction or selection");
            int count = McpInput.Int(args, SETTING_THRESHOLD_COUNT, minimum, maximum, threshold);
            bool direction = Has(args, SETTING_THRESHOLD_DIRECTION) ? Boolean(args, SETTING_THRESHOLD_DIRECTION) : above;
            bool animals = Has(args, SETTING_COUNT_CRITTERS) ? Boolean(args, SETTING_COUNT_CRITTERS) : critters;
            bool includeEggs = Has(args, SETTING_COUNT_EGGS) ? Boolean(args, SETTING_COUNT_EGGS) : eggs;
            return new JObject
            {
                [SETTING_THRESHOLD_COUNT] = count, [SETTING_THRESHOLD_DIRECTION] = direction,
                [SETTING_COUNT_CRITTERS] = animals, [SETTING_COUNT_EGGS] = includeEggs,
                ["changed"] = count != threshold || direction != above || animals != critters || includeEggs != eggs
            };
        }

        /// <summary>只改原生侧栏的四个设置。实际计数和信号由后续模拟步刷新，不能代替门体状态。</summary>
        private static JObject SetCritterCount(DeviceTarget target, JObject args)
        {
            var sensor = target.GameObject.GetComponent<LogicCritterCountSensor>();
            JObject plan = CritterCountPlan(args, (int)sensor.RangeMin, (int)sensor.RangeMax,
                sensor.countThreshold, sensor.ActivateAboveThreshold, sensor.countCritters, sensor.countEggs);
            if ((bool)plan["changed"])
            {
                if (Has(args, SETTING_THRESHOLD_COUNT)) sensor.Threshold = (int)plan[SETTING_THRESHOLD_COUNT];
                if (Has(args, SETTING_THRESHOLD_DIRECTION)) sensor.ActivateAboveThreshold = (bool)plan[SETTING_THRESHOLD_DIRECTION];
                if (Has(args, SETTING_COUNT_CRITTERS)) sensor.countCritters = (bool)plan[SETTING_COUNT_CRITTERS];
                if (Has(args, SETTING_COUNT_EGGS)) sensor.countEggs = (bool)plan[SETTING_COUNT_EGGS];
            }
            JObject result = Snapshot(target);
            foreach (string key in new[] { SETTING_THRESHOLD_COUNT, SETTING_THRESHOLD_DIRECTION, SETTING_COUNT_CRITTERS, SETTING_COUNT_EGGS })
                if (!JToken.DeepEquals(result[key], plan[key]))
                    throw new InvalidOperationException("Critter sensor setting did not persist: " + key);
            result["changed"] = (bool)plan["changed"];
            return result;
        }

        /// <summary>应用经原生范围限制的阈值和方向，并通过同一接口回读确认。</summary>
        internal static void ApplyThresholdSettings(JObject args, string thresholdField, float minimum, float maximum,
            Func<float> readThreshold, Action<float> writeThreshold, Func<bool> readDirection, Action<bool> writeDirection)
        {
            if (Has(args, thresholdField))
            {
                float threshold = Number(args, thresholdField);
                if (threshold < minimum || threshold > maximum)
                    throw new ArgumentOutOfRangeException(thresholdField, "threshold must be within the native sensor range");
                writeThreshold(threshold);
            }
            if (Has(args, SETTING_THRESHOLD_DIRECTION)) writeDirection(Boolean(args, SETTING_THRESHOLD_DIRECTION));
            if (Has(args, thresholdField) && Math.Abs(readThreshold() - Number(args, thresholdField)) > 0.00001f)
                throw new InvalidOperationException("Sensor threshold did not persist");
            if (Has(args, SETTING_THRESHOLD_DIRECTION) && readDirection() != Boolean(args, SETTING_THRESHOLD_DIRECTION))
                throw new InvalidOperationException("Sensor direction did not persist");
        }

        /// <summary>使用玩家的切换入口。相同目标值重复请求时不翻转，线路和门的反应需另行验证。</summary>
        internal static bool ApplySwitchSignal(JObject args, Func<bool> read, System.Action toggle)
        {
            EnsureSettingFields(args, SETTING_SIGNAL_GREEN);
            bool green = Boolean(args, SETTING_SIGNAL_GREEN);
            if (read() == green) return false;
            toggle();
            if (read() != green) throw new InvalidOperationException("Logic switch did not retain the requested signal");
            return true;
        }

        /// <summary>智能电池与原版气液储库都把低位映射为 DeactivateValue，高位为 ActivateValue。</summary>
        internal static IActivationRangeTarget PercentTarget(GameObject gameObject)
        {
            BatterySmart battery = gameObject.GetComponent<BatterySmart>();
            if (battery != null) return battery;
            string prefab = gameObject.GetComponent<KPrefabID>()?.PrefabTag.Name;
            if (prefab != "LiquidReservoir" && prefab != "GasReservoir") return null;
            SmartReservoir reservoir = gameObject.GetComponent<SmartReservoir>();
            return reservoir == null ? null : (IActivationRangeTarget)reservoir;
        }

        /// <summary>先校验整组参数，跨过旧范围时先移动远端以免暂时反转迟滞。相同值不刷新输出。</summary>
        internal static bool ApplyPercentRange(JObject args, float minimum, float maximum,
            Func<float> readLower, Func<float> readUpper, Action<float> writeLower, Action<float> writeUpper)
        {
            EnsureSettingFields(args, SETTING_PERCENT_LOW, SETTING_PERCENT_HIGH);
            if (!Has(args, SETTING_PERCENT_LOW) && !Has(args, SETTING_PERCENT_HIGH))
                throw new ArgumentException("Specify at least one percentage threshold");
            float currentLower = readLower(), currentUpper = readUpper();
            float lower = Has(args, SETTING_PERCENT_LOW) ? Number(args, SETTING_PERCENT_LOW) : currentLower;
            float upper = Has(args, SETTING_PERCENT_HIGH) ? Number(args, SETTING_PERCENT_HIGH) : currentUpper;
            if (!(minimum <= lower && lower <= upper && upper <= maximum) ||
                lower != Math.Round(lower) || upper != Math.Round(upper))
                throw new ArgumentOutOfRangeException("range", "Expected whole percent values within the device range, lower <= upper");
            if (lower == currentLower && upper == currentUpper) return false;
            if (lower > currentUpper) writeUpper(upper);
            if (lower != currentLower) writeLower(lower);
            if (lower <= currentUpper && upper != currentUpper) writeUpper(upper);
            if (readLower() != lower || readUpper() != upper)
                throw new InvalidOperationException("Device threshold range did not persist");
            return true;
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

        /// <summary>仅列出当前游戏的制冰机选项，装载中已有的雪或冰不会因更改目标而自动转换。</summary>
        internal static IEnumerable<string> IceProducts() =>
            IceMachineConfig.ELEMENT_OPTIONS.Select(tag => tag.Name).Where(key => key == "Ice" || key == "Snow").Distinct();

        internal static bool ApplyIceProduct(JObject args, IEnumerable<string> available, Func<string> read, Action<string> write)
        {
            EnsureSettingFields(args, SETTING_ICE_PRODUCT);
            JToken value = args[SETTING_ICE_PRODUCT];
            string product = value?.Type == JTokenType.String ? (string)value : null;
            if ((product != "Ice" && product != "Snow") || available == null || !available.Contains(product, StringComparer.Ordinal))
                throw new ArgumentException("iceProduct requires a current native choice (Ice or Snow)");
            if (read() == product) return false;
            write(product);
            if (read() != product) throw new InvalidOperationException("The Ice Maker did not confirm iceProduct. Re-read the device before making any further changes.");
            return true;
        }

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
