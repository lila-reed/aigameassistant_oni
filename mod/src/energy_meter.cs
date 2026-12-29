using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只累计已查询用电设备在本次加载后从原生分配器得到的电量。</summary>
    internal static class EnergyMeter
    {
        private static ConditionalWeakTable<EnergyConsumer, EnergySample> samples =
            new ConditionalWeakTable<EnergyConsumer, EnergySample>();
        private static bool installed, fault;

        internal static void Install()
        {
            if (installed || fault) return;
            try
            {
                var fromGenerator = AccessTools.Method(typeof(CircuitManager), "PowerFromGenerator",
                    new[] { typeof(float), typeof(Generator), typeof(IEnergyConsumer) });
                var fromBattery = AccessTools.Method(typeof(CircuitManager), "PowerFromBatteries",
                    new[] { typeof(float), typeof(List<Battery>), typeof(IEnergyConsumer) });
                if (fromGenerator?.ReturnType != typeof(float) || fromBattery?.ReturnType != typeof(float))
                    throw new MissingMethodException("CircuitManager energy distribution");
                var owner = new Harmony("Lila.OniMcp.EnergyMeter");
                var before = new HarmonyMethod(AccessTools.Method(typeof(EnergyMeter), nameof(Before)));
                owner.Patch(fromGenerator, prefix: before,
                    postfix: new HarmonyMethod(AccessTools.Method(typeof(EnergyMeter), nameof(GeneratorAfter))));
                owner.Patch(fromBattery, prefix: before,
                    postfix: new HarmonyMethod(AccessTools.Method(typeof(EnergyMeter), nameof(BatteryAfter))));
                installed = true;
            }
            catch (Exception e) { Disable(e); }
        }

        internal static void Reset() { samples = new ConditionalWeakTable<EnergyConsumer, EnergySample>(); }

        private static void Disable(Exception e)
        {
            fault = true;
            Reset();
            Debug.LogWarning("[Lila.OniMcp] energy meter disabled: " + e.GetType().Name);
        }

        // 两个原生方法都会在方法体内改写第一个形参，再返回剩余需求。要用进入前的值。
        private static void Before(float __0, out float __state) { __state = __0; }
        private static void GeneratorAfter(IEnergyConsumer __2, float __state, float __result) =>
            Observe(__2, __state, __result, false);
        private static void BatteryAfter(IEnergyConsumer __2, float __state, float __result) =>
            Observe(__2, __state, __result, true);

        private static void Observe(IEnergyConsumer device, float before, float after, bool fromBattery)
        {
            if (!installed || fault || !(device is EnergyConsumer consumer)) return;
            try
            {
                if (samples.TryGetValue(consumer, out var meter))
                    meter.Record(before, after, fromBattery);
            }
            catch (Exception e) { Disable(e); }
        }

        internal static JObject Read(EnergyConsumer consumer)
        {
            if (!installed || fault || GameClock.Instance == null || consumer.IsVirtual) return null;
            double now = GameClock.Instance.GetTimeAsDouble();
            if (!samples.TryGetValue(consumer, out var meter))
            {
                meter = new EnergySample(now);
                samples.Add(consumer, meter);
            }
            return meter.Snapshot(now);
        }
    }
}
