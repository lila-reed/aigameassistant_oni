using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>以原生实际排放回调计量可见气液出口及管道输入；仅保存在本次进程内。</summary>
    internal static class ConduitMeter
    {
        private const string HarmonyId = "Lila.OniMcp.ConduitMeter";
        private const double MIN_OILWELL_RELEASE_KG = 0.001d;
        private static readonly Dictionary<string, Counter> Counters = new Dictionary<string, Counter>(StringComparer.Ordinal);
        private static readonly Dictionary<int, WeakReference<Vent>> KnownVents = new Dictionary<int, WeakReference<Vent>>();
        private static bool installed;
        private const string ValveOutput = "meter_valve_transfer";
        private static bool valveMeter, valveFault;
        private static string installError;
        private static string hookError;
        private static string generation = Guid.NewGuid().ToString("N");
        private static string generationReason = "install";

        [ThreadStatic]
        private static ConduitDispenser activeDispenser;

        /// <summary>按设备和元素区分的计量器；Vent 的 native lifetime 为存档累计，其他源为空。</summary>
        private sealed class Counter
        {
            internal int id, world, x, y;
            internal string prefab, output, conduit, element;
            internal double kg, lastEventKg;
            internal double? nativeLifetimeStartKg, nativeLifetimeNowKg, firstGameSeconds, lastGameSeconds;
            internal int events;
            internal bool resetCalibrated;
        }

        /// <summary>油井盖排气调用前的只读快照。</summary>
        private sealed class OilReleaseState
        {
            internal int world, x, y, id;
            internal string prefab;
            internal SimHashes element;
            internal float massBefore;
        }

        /// <summary>安装专属 Harmony hook；所有目标签名缺失时完整撤销并记录错误。</summary>
        internal static bool Install(Harmony harmony)
        {
            if (installed) return true;
            if (harmony == null) throw new ArgumentNullException(nameof(harmony));

            var owner = new Harmony(HarmonyId);
            try
            {
                Type ventType = AccessTools.TypeByName("Vent");
                Type dispenserType = AccessTools.TypeByName("ConduitDispenser");
                Type flowType = AccessTools.TypeByName("ConduitFlow");
                Type oilwellType = AccessTools.TypeByName("OilWellCap");
                MethodInfo ventEmission = ventType == null ? null : AccessTools.Method(ventType, "UpdateVentedMass", new[] { typeof(SimHashes), typeof(float) });
                MethodInfo ventSpawn = ventType == null ? null : AccessTools.Method(ventType, "OnSpawn");
                MethodInfo dispense = dispenserType == null ? null : AccessTools.Method(dispenserType, "Dispense", new[] { typeof(float) });
                MethodInfo addElement = flowType == null ? null : AccessTools.Method(flowType, "AddElement", new[] {
                    typeof(int), typeof(SimHashes), typeof(float), typeof(float), typeof(byte), typeof(int)
                });
                MethodInfo oilRelease = oilwellType == null ? null : AccessTools.Method(oilwellType, "ReleaseGasPressure", new[] { typeof(float) });
                if (ventEmission == null || ventSpawn == null || dispense == null || addElement == null || oilRelease == null)
                    throw new MissingMethodException("Required native vent, dispenser, conduit flow, or oilwell release method is unavailable");

                owner.Patch(ventSpawn, postfix: new HarmonyMethod(AccessTools.Method(typeof(ConduitMeter), nameof(VentSpawnPostfix))));
                owner.Patch(ventEmission, postfix: new HarmonyMethod(AccessTools.Method(typeof(ConduitMeter), nameof(VentEmissionPostfix))));
                owner.Patch(dispense,
                    prefix: new HarmonyMethod(AccessTools.Method(typeof(ConduitMeter), nameof(DispenserPrefix))),
                    finalizer: new HarmonyMethod(AccessTools.Method(typeof(ConduitMeter), nameof(DispenserFinalizer))));
                owner.Patch(addElement, postfix: new HarmonyMethod(AccessTools.Method(typeof(ConduitMeter), nameof(AddElementPostfix))));
                owner.Patch(oilRelease,
                    prefix: new HarmonyMethod(AccessTools.Method(typeof(ConduitMeter), nameof(OilReleasePrefix))),
                    postfix: new HarmonyMethod(AccessTools.Method(typeof(ConduitMeter), nameof(OilReleasePostfix))));
                valveMeter = InstallValveMeter(owner);
                installed = true;
                installError = null;
                hookError = null;
                return true;
            }
            catch (Exception error)
            {
                try { owner.UnpatchAll(HarmonyId); } catch { }
                installError = error.GetType().Name + ": " + error.Message;
                Debug.LogWarning("[Lila.OniMcp] ConduitMeter unavailable: " + installError);
                installed = false;
                return false;
            }
        }

        /// <summary>清空本会话计量并开始新代次；原生模拟和存档中的 lifetime 值不受影响。</summary>
        internal static void Reset(string reason = "manual-reset")
        {
            Counters.Clear();
            valveFault = false;
            hookError = null;
            if (reason == "unload") KnownVents.Clear();
            foreach (KeyValuePair<int, WeakReference<Vent>> pair in KnownVents.ToArray())
            {
                Vent vent;
                if (!pair.Value.TryGetTarget(out vent) || vent == null || !vent.gameObject.activeInHierarchy)
                { KnownVents.Remove(pair.Key); continue; }
                if (vent.endpointType != Endpoint.Sink || !TryLocation(vent, out int world, out int x, out int y)) continue;
                KPrefabID prefab = vent.GetComponent<KPrefabID>();
                if (prefab == null || prefab.InstanceID != pair.Key) continue;
                string conduit = vent.conduitType.ToString().ToLowerInvariant();
                foreach (KeyValuePair<SimHashes, float> lifetime in vent.lifeTimeVentMass)
                {
                    if (float.IsNaN(lifetime.Value) || float.IsInfinity(lifetime.Value) || lifetime.Value < 0f)
                        throw new InvalidOperationException("Vent native lifetime counter is invalid during calibration");
                    string key = world + "|" + pair.Key + "|actual_vent_output|" + lifetime.Key;
                    Counters[key] = new Counter
                    {
                        id = pair.Key, world = world, x = x, y = y, prefab = Prefab(vent),
                        output = "actual_vent_output", conduit = conduit, element = lifetime.Key.ToString(),
                        kg = 0d, nativeLifetimeStartKg = lifetime.Value, nativeLifetimeNowKg = lifetime.Value,
                        resetCalibrated = true
                    };
                }
            }
            generation = Guid.NewGuid().ToString("N");
            generationReason = string.IsNullOrWhiteSpace(reason) ? "unspecified" : reason;
        }

        /// <summary>读取可见出口累计与断供间隔；未安装或 hook 出错时明确报错，不返回伪零结果。</summary>
        internal static JObject Read(JObject query)
        {
            if (!installed) throw new InvalidOperationException("ConduitMeter is unavailable: " + (installError ?? "not installed"));
            if (!string.IsNullOrEmpty(hookError)) throw new InvalidOperationException("ConduitMeter hook failed; readings are not trustworthy: " + hookError);
            query = query ?? new JObject();
            foreach (JProperty property in query.Properties())
                if (property.Name != "group" && property.Name != "world" && property.Name != "buildingId") throw new ArgumentException("Unexpected field: " + property.Name);
            int? world = query["world"] == null ? (int?)null : ReadInt(query, "world", 0, 254);
            int? buildingId = query["buildingId"] == null ? (int?)null : ReadInt(query, "buildingId", 1, int.MaxValue);
            double now = CurrentGameSeconds();
            var rows = new JArray();
            foreach (Counter meter in Counters.Values
                .Where(item => (!world.HasValue || item.world == world.Value) && (!buildingId.HasValue || item.id == buildingId.Value))
                .Where(item => item.output != ValveOutput || (valveMeter && !valveFault))
                .Where(item => IsVisible(item.world, item.x, item.y))
                .OrderBy(item => item.world).ThenBy(item => item.id).ThenBy(item => item.output, StringComparer.Ordinal).ThenBy(item => item.element, StringComparer.Ordinal))
            {
                rows.Add(new JObject
                {
                    ["world"] = meter.world, ["buildingId"] = meter.id, ["x"] = meter.x, ["y"] = meter.y,
                    ["prefab"] = meter.prefab, ["output"] = meter.output, ["conduit"] = meter.conduit,
                    ["element"] = meter.element, ["actualSinceResetKg"] = meter.kg,
                    ["eventCount"] = meter.events, ["firstEventGameSeconds"] = meter.firstGameSeconds.HasValue ? (JToken)new JValue(meter.firstGameSeconds.Value) : JValue.CreateNull(),
                    ["lastEventGameSeconds"] = meter.lastGameSeconds.HasValue ? (JToken)new JValue(meter.lastGameSeconds.Value) : JValue.CreateNull(),
                    ["lastEventKg"] = meter.lastEventKg,
                    ["secondsSinceLastOutput"] = meter.lastGameSeconds.HasValue ? (JToken)new JValue(Math.Max(0d, now - meter.lastGameSeconds.Value)) : JValue.CreateNull(),
                    ["nativeLifetimeStartKg"] = meter.nativeLifetimeStartKg.HasValue ? (JToken)new JValue(meter.nativeLifetimeStartKg.Value) : JValue.CreateNull(),
                    ["nativeLifetimeNowKg"] = meter.nativeLifetimeNowKg.HasValue ? (JToken)new JValue(meter.nativeLifetimeNowKg.Value) : JValue.CreateNull(),
                    ["calibratedAtReset"] = meter.resetCalibrated,
                    ["unobservedNativeLifetimeDeltaKg"] = meter.nativeLifetimeStartKg.HasValue && meter.nativeLifetimeNowKg.HasValue
                        ? (JToken)new JValue(Math.Max(0d, meter.nativeLifetimeNowKg.Value - meter.nativeLifetimeStartKg.Value - meter.kg))
                        : JValue.CreateNull(),
                    ["nativeLifetimeMeaning"] = meter.nativeLifetimeStartKg.HasValue
                        ? (meter.resetCalibrated
                            ? "Vent serialized lifetime mass; start is calibrated at ConduitMeter.Reset; unobserved delta may include output while source location was hidden"
                            : "Vent serialized lifetime mass; start is the native total immediately before this session's first visible counted emission")
                        : "unavailable for this source; actualSinceResetKg is measured from native accepted output"
                });
            }
            return new JObject
            {
                ["installed"] = true,
                ["meterValveTransferAvailable"] = valveMeter && !valveFault,
                ["generation"] = generation,
                ["generationReason"] = generationReason,
                ["session"] = Mod.Bridge?.identity.Session,
                ["timeSeconds"] = now,
                ["scope"] = "RAM since ConduitMeter.Reset; visible source cells only; counters are not saved",
                ["measurement"] = "Vent.UpdateVentedMass reports native emitted mass; ConduitFlow.AddElement result reports mass actually accepted by an output conduit; OilWellCap.ReleaseGasPressure reports native gas mass removed and emitted when at least 0.001 kg. Meter valve transfers (when available) are a separate cross-section. Never add them to upstream or downstream totals",
                ["counters"] = rows
            };
        }

        // 计量阀是中途截面。若版本改变了可选回调，应保留已有排口和泵的读数。
        private static bool InstallValveMeter(Harmony owner)
        {
            try
            {
                MethodInfo transfer = AccessTools.Method(typeof(LimitValve), "OnMassTransfer", new[] {
                    typeof(SimHashes), typeof(float), typeof(float), typeof(byte), typeof(int), typeof(Pickupable)
                });
                if (transfer == null || transfer.ReturnType != typeof(void)) return false;
                owner.Patch(transfer, postfix: new HarmonyMethod(AccessTools.Method(typeof(ConduitMeter), nameof(ValvePostfix))));
                return true;
            }
            catch (Exception error)
            {
                Debug.LogWarning("[Lila.OniMcp] Meter valve observation unavailable: " + error.Message);
                return false;
            }
        }

        private static void ValvePostfix(LimitValve __instance, SimHashes __0, float __1)
        {
            if (!valveMeter || valveFault || !FinitePositive(__1)) return;
            try
            {
                int id = BuildingId(__instance);
                if (id <= 0) return;
                var building = __instance.GetComponent<Building>();
                if (building == null) return;
                int cell = building.GetCell();
                if (!Grid.IsValidCell(cell) || !Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell)) return;
                Grid.CellToXY(cell, out int x, out int y);
                Record(id, Grid.WorldIdx[cell], x, y, Prefab(__instance), ValveOutput,
                    __instance.conduitType.ToString().ToLowerInvariant(), __0.ToString(), __1, null, null);
            }
            catch (Exception error)
            {
                valveFault = true;
                Debug.LogWarning("[Lila.OniMcp] Incomplete meter valve observations: " + error.Message);
            }
        }

        /// <summary>在 ConduitDispenser 原生派发期间标记来源，不遍历地图或容器。</summary>
        private static void DispenserPrefix(ConduitDispenser __instance, out ConduitDispenser __state)
        {
            __state = activeDispenser;
            activeDispenser = __instance;
        }

        /// <summary>无论派发正常结束还是抛错，都恢复嵌套调用前的来源状态。</summary>
        private static Exception DispenserFinalizer(Exception __exception, ConduitDispenser __state)
        {
            activeDispenser = __state;
            return __exception;
        }

        /// <summary>按 ConduitFlow.AddElement 实际接受的质量记录设备输出，不用请求量或额定流量。</summary>
        private static void AddElementPostfix(ConduitFlow __instance, int __0, SimHashes __1, float __result)
        {
            ConduitDispenser source = activeDispenser;
            if (source == null || !FinitePositive(__result)) return;
            try
            {
                ConduitFlow expectedFlow = source.GetConduitManager();
                if (expectedFlow != __instance) return;
                Component component = source;
                if (!TryLocation(component, out int world, out int x, out int y)) return;
                int id = BuildingId(component);
                if (id <= 0) throw new InvalidOperationException("Conduit dispenser has no stable building ID");
                string prefab = Prefab(component);
                string conduit = source.conduitType.ToString().ToLowerInvariant();
                Record(id, world, x, y, prefab, "actual_pipe_output", conduit, __1.ToString(), __result, null, null);
            }
            catch (Exception error) { SetHookError(error); }
        }

        /// <summary>Vent 的原生 lifetime 记账仅在 Exhaust.EmitCommon 已完成输出后调用。</summary>
        private static void VentEmissionPostfix(Vent __instance, SimHashes __0, float __1)
        {
            if (!FinitePositive(__1) || __instance == null || __instance.endpointType != Endpoint.Sink) return;
            try
            {
                Component component = __instance;
                if (!TryLocation(component, out int world, out int x, out int y)) return;
                float cumulative;
                if (__instance.lifeTimeVentMass == null || !__instance.lifeTimeVentMass.TryGetValue(__0, out cumulative) ||
                    float.IsNaN(cumulative) || float.IsInfinity(cumulative))
                    throw new InvalidOperationException("Vent native lifetime counter did not update");
                double before = (double)cumulative - __1;
                if (before < -0.0001d) throw new InvalidOperationException("Vent native lifetime counter is inconsistent with emitted mass");
                if (before < 0d) before = 0d;
                int id = BuildingId(component);
                if (id <= 0) throw new InvalidOperationException("Vent has no stable building ID");
                string conduit = __instance.conduitType.ToString().ToLowerInvariant();
                Record(id, world, x, y, Prefab(component), "actual_vent_output", conduit, __0.ToString(), __1, before, cumulative);
            }
            catch (Exception error) { SetHookError(error); }
        }

        /// <summary>注册已生成的原生 Vent，供显式 Reset 时读取累计基线，不逐帧扫描地图。</summary>
        private static void VentSpawnPostfix(Vent __instance)
        {
            try
            {
                if (__instance == null) return;
                int id = BuildingId(__instance);
                if (id > 0) KnownVents[id] = new WeakReference<Vent>(__instance);
            }
            catch (Exception error) { SetHookError(error); }
        }

        /// <summary>在油井盖释气前读取其储气质量；不写入或改变该存储。</summary>
        private static void OilReleasePrefix(OilWellCap __instance, float __0, out OilReleaseState __state)
        {
            __state = null;
            try
            {
                if (__instance == null) return;
                Component component = __instance;
                if (!TryLocation(component, out int world, out int x, out int y)) return;
                SimHashes element = __instance.gasElement;
                PrimaryElement stored = __instance.GetComponent<Storage>()?.FindPrimaryElement(element);
                __state = new OilReleaseState
                {
                    world = world, x = x, y = y, id = BuildingId(component),
                    prefab = Prefab(component), element = element, massBefore = stored == null ? 0f : stored.Mass
                };
            }
            catch (Exception error) { SetHookError(error); }
        }

        /// <summary>只累计油井盖确实从内部存储释放且达到原生 0.001 kg 排气阈值的质量。</summary>
        private static void OilReleasePostfix(OilWellCap __instance, OilReleaseState __state)
        {
            if (__state == null) return;
            try
            {
                PrimaryElement stored = __instance.GetComponent<Storage>()?.FindPrimaryElement(__state.element);
                float after = stored == null ? 0f : stored.Mass;
                double released = (double)__state.massBefore - after;
                if (double.IsNaN(released) || double.IsInfinity(released) || released < 0d)
                    throw new InvalidOperationException("Oil well gas storage changed inconsistently during native release");
                if (released < MIN_OILWELL_RELEASE_KG) return;
                if (__state.id <= 0) throw new InvalidOperationException("Oil well cap has no stable building ID");
                Record(__state.id, __state.world, __state.x, __state.y, __state.prefab, "actual_oilwell_gas_release", "gas",
                    __state.element.ToString(), released, null, null);
            }
            catch (Exception error) { SetHookError(error); }
        }

        /// <summary>将一笔经原生接口确认的正质量事件加入会话计数。</summary>
        private static void Record(int id, int world, int x, int y, string prefab, string output, string conduit, string element,
            double kg, double? nativeBefore, double? nativeAfter)
        {
            if (!FinitePositive(kg)) return;
            string key = world + "|" + id + "|" + output + "|" + element;
            if (!Counters.TryGetValue(key, out Counter meter))
            {
                meter = new Counter
                {
                    id = id, world = world, x = x, y = y, prefab = prefab, output = output, conduit = conduit, element = element,
                    nativeLifetimeStartKg = nativeBefore, resetCalibrated = false
                };
                Counters.Add(key, meter);
            }
            else if (nativeAfter.HasValue && meter.nativeLifetimeNowKg.HasValue &&
                nativeAfter.Value + 0.01d < meter.nativeLifetimeNowKg.Value)
            {
                throw new InvalidOperationException("Vent native lifetime total moved backwards");
            }
            double now = CurrentGameSeconds();
            meter.x = x; meter.y = y; meter.prefab = prefab; meter.conduit = conduit;
            meter.kg += kg;
            meter.lastEventKg = kg;
            meter.events++;
            if (!meter.firstGameSeconds.HasValue) meter.firstGameSeconds = now;
            meter.lastGameSeconds = now;
            if (nativeAfter.HasValue) meter.nativeLifetimeNowKg = nativeAfter;
        }

        /// <summary>读取原生 building anchor，并要求它目前处于有效可见世界。</summary>
        private static bool TryLocation(Component component, out int world, out int x, out int y)
        {
            int cell = Grid.PosToCell(component.transform.position);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell))
            { world = x = y = -1; return false; }
            world = Grid.WorldIdx[cell];
            Grid.CellToXY(cell, out x, out y);
            return true;
        }

        /// <summary>取得稳定 prefab 实例编号。</summary>
        private static int BuildingId(Component component)
        {
            KPrefabID prefab = component == null ? null : component.GetComponent<KPrefabID>();
            return prefab == null ? 0 : prefab.InstanceID;
        }

        /// <summary>返回原生 prefab 标识。</summary>
        private static string Prefab(Component component)
        {
            KPrefabID prefab = component == null ? null : component.GetComponent<KPrefabID>();
            return prefab == null ? component.gameObject.name : prefab.PrefabTag.Name;
        }

        /// <summary>检查当前格仍然是同一世界内可见位置。</summary>
        private static bool IsVisible(int world, int x, int y)
        {
            if (x < 0 || y < 0 || x >= Grid.WidthInCells || y >= Grid.HeightInCells) return false;
            int cell = Grid.XYToCell(x, y);
            return Grid.IsWorldValidCell(cell) && Grid.WorldIdx[cell] == world && Grid.IsVisible(cell);
        }

        /// <summary>读取有限游戏时间。</summary>
        private static double CurrentGameSeconds()
        {
            if (GameClock.Instance == null) throw new InvalidOperationException("Game clock is unavailable; delivery intervals cannot be measured");
            double value = GameClock.Instance.GetTimeAsDouble();
            if (double.IsNaN(value) || double.IsInfinity(value)) throw new InvalidOperationException("Game clock returned an invalid time");
            return value;
        }

        /// <summary>记录 hook 失效原因，使后续读取明确失败而非报告零值。</summary>
        private static void SetHookError(Exception error)
        {
            if (string.IsNullOrEmpty(hookError)) hookError = error.GetType().Name + ": " + error.Message;
        }

        /// <summary>检查实际输出质量为有限正值。</summary>
        private static bool FinitePositive(double value) => value > 0d && !double.IsNaN(value) && !double.IsInfinity(value);

        /// <summary>读取严格范围内整数参数。</summary>
        private static int ReadInt(JObject query, string key, int min, int max)
        {
            if (query[key] == null || query[key].Type != JTokenType.Integer) throw new ArgumentException("Expected integer: " + key);
            int value = (int)query[key];
            if (value < min || value > max) throw new ArgumentOutOfRangeException(key);
            return value;
        }
    }
}
