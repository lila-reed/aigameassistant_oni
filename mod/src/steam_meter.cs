using System;
using System.Runtime.CompilerServices;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>按实际机组记录被查询后吸入的蒸汽与发电时长。没有订阅的机组不采样。</summary>
    internal static class SteamMeter
    {
        private static ConditionalWeakTable<SteamTurbine, SteamSample> samples =
            new ConditionalWeakTable<SteamTurbine, SteamSample>();
        private static bool installed, fault, generationInstalled, generationFault;

        internal static void Install()
        {
            if (installed) return;
            try
            {
                var consume = AccessTools.Method(typeof(SteamTurbine), "OnSimConsume", new[] { typeof(Sim.MassConsumedCallback) });
                var tick = AccessTools.Method(typeof(SteamTurbine), "EnergySim200ms", new[] { typeof(float) });
                if (consume == null || tick == null) throw new MissingMethodException("SteamTurbine sampling");
                var owner = new Harmony("Lila.OniMcp.SteamMeter");
                owner.Patch(consume, postfix: new HarmonyMethod(AccessTools.Method(typeof(SteamMeter), nameof(Consume))));
                owner.Patch(tick, postfix: new HarmonyMethod(AccessTools.Method(typeof(SteamMeter), nameof(Tick))));
                installed = true;
            }
            catch (Exception e) { Disable(e); }
            if (!installed) return;
            // 发电入口独立安装，失败不影响原有吸汽计量。
            try
            {
                var generate = typeof(Generator).GetMethod("GenerateJoules", new[] { typeof(float), typeof(bool) });
                if (generate == null) throw new MissingMethodException("Generator.GenerateJoules");
                new Harmony("Lila.OniMcp.SteamGenerationMeter").Patch(generate,
                    postfix: new HarmonyMethod(AccessTools.Method(typeof(SteamMeter), nameof(Generate))));
                generationInstalled = true;
            }
            catch (Exception e) { DisableGeneration(e); }
        }

        internal static void Reset() { samples = new ConditionalWeakTable<SteamTurbine, SteamSample>(); }

        private static void Disable(Exception e)
        {
            fault = true;
            Reset();
            Debug.LogWarning("[Lila.OniMcp] steam meter disabled: " + e.GetType().Name);
        }

        private static void DisableGeneration(Exception e)
        {
            generationFault = true;
            Debug.LogWarning("[Lila.OniMcp] steam generation meter disabled: " + e.GetType().Name);
        }

        private static void Generate(Generator __instance, float __0)
        {
            if (generationFault || !(__instance is SteamTurbine turbine)) return;
            try
            {
                if (samples.TryGetValue(turbine, out var meter))
                    meter.Generate(__0, RoomAnalysis.SteamFullyVisible(turbine));
            }
            catch (Exception e) { DisableGeneration(e); }
        }

        private static void Consume(SteamTurbine __instance, Sim.MassConsumedCallback __0)
        {
            try
            {
                if (samples.TryGetValue(__instance, out var meter)) meter.Consume(__0.mass, __0.temperature);
            }
            catch (Exception e) { Disable(e); }
        }

        private static void Tick(SteamTurbine __instance, float __0)
        {
            try
            {
                if (samples.TryGetValue(__instance, out var meter))
                    meter.Tick(__0, __instance.IsProducingPower(), __instance.GetComponent<PrimaryElement>()?.Temperature);
            }
            catch (Exception e) { Disable(e); }
        }

        internal static JObject Read(SteamTurbine turbine)
        {
            if (!installed || fault || GameClock.Instance == null) return null;
            double now = GameClock.Instance.GetTimeAsDouble();
            if (!samples.TryGetValue(turbine, out var meter))
            {
                meter = new SteamSample(now);
                samples.Add(turbine, meter);
            }
            return meter.Snapshot(now, generationInstalled && !generationFault);
        }
    }
}
