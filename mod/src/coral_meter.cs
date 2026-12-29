using System;
using System.Runtime.CompilerServices;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只为查过的实例记账。气泡生成、鱼的耗氧请求和气室净增是三种不同的量。</summary>
    internal static class CoralMeter
    {
        private static ConditionalWeakTable<OxyCoral.Instance, CoralSample> bubbles =
            new ConditionalWeakTable<OxyCoral.Instance, CoralSample>();
        private static ConditionalWeakTable<SurfaceAirConsumerMonitor.Instance, SurfaceDemandSample> requests =
            new ConditionalWeakTable<SurfaceAirConsumerMonitor.Instance, SurfaceDemandSample>();
        private static bool installed, fault;

        internal static void Install()
        {
            if (installed || fault) return;
            try
            {
                var create = AccessTools.Method(typeof(OxyCoral.Instance), "CreateOxygenBubble", new[] { typeof(int), typeof(float) });
                var consume = AccessTools.Method(typeof(SurfaceAirConsumerStates.Instance), "ConsumeOxygen", new[] { typeof(float) });
                if (create?.ReturnType != typeof(void) || consume?.ReturnType != typeof(void))
                    throw new MissingMethodException("Coral or surface oxygen method");
                var owner = new Harmony("Lila.OniMcp.CoralMeter");
                owner.Patch(create, postfix: new HarmonyMethod(AccessTools.Method(typeof(CoralMeter), nameof(Emit))));
                owner.Patch(consume, postfix: new HarmonyMethod(AccessTools.Method(typeof(CoralMeter), nameof(Request))));
                installed = true;
            }
            catch (Exception e) { Disable(e); }
        }

        internal static void Reset()
        {
            bubbles = new ConditionalWeakTable<OxyCoral.Instance, CoralSample>();
            requests = new ConditionalWeakTable<SurfaceAirConsumerMonitor.Instance, SurfaceDemandSample>();
        }

        private static void Disable(Exception e)
        {
            fault = true;
            Reset();
            Debug.LogWarning("[Lila.OniMcp] coral meter disabled: " + e.GetType().Name);
        }

        private static bool VisiblePair(int cell, int target)
        {
            return Grid.IsWorldValidCell(cell) && Grid.IsVisible(cell) && Grid.IsWorldValidCell(target) &&
                Grid.IsVisible(target) && Grid.WorldIdx[cell] == Grid.WorldIdx[target];
        }

        private static void Emit(OxyCoral.Instance __instance, int __0, float __1, bool __runOriginal)
        {
            if (!__runOriginal || !installed || fault) return;
            try
            {
                if (!bubbles.TryGetValue(__instance, out var meter)) return;
                if (GameClock.Instance == null || !VisiblePair(Grid.PosToCell(__instance), __0))
                {
                    bubbles.Remove(__instance);
                    return;
                }
                var position = Grid.CellToXY(__0);
                meter.Record(GameClock.Instance.GetTimeAsDouble(), position.x, position.y, __1,
                    __instance.GetComponent<PrimaryElement>()?.Temperature);
            }
            catch (Exception e) { Disable(e); }
        }

        private static void Request(SurfaceAirConsumerStates.Instance __instance, float __0, bool __runOriginal)
        {
            if (!__runOriginal || !installed || fault) return;
            try
            {
                var fish = __instance.monitor;
                if (fish == null || !requests.TryGetValue(fish, out var meter)) return;
                int cell = Grid.PosToCell(__instance);
                if (GameClock.Instance == null || !VisiblePair(cell, Grid.CellAbove(cell)))
                {
                    requests.Remove(fish);
                    return;
                }
                // 原生 ConsumeMass 未注册实收回调。这里绝不把请求量当作实收量。
                meter.Record(GameClock.Instance.GetTimeAsDouble(), __0, __instance.def.consumptionRate,
                    __instance.def.consumeDuration);
            }
            catch (Exception e) { Disable(e); }
        }

        internal static JObject Read(OxyCoral.Instance coral)
        {
            if (!installed || fault || GameClock.Instance == null) return null;
            double now = GameClock.Instance.GetTimeAsDouble();
            return bubbles.GetValue(coral, _ => new CoralSample(now)).Snapshot(now);
        }

        internal static JObject Read(SurfaceAirConsumerMonitor.Instance fish)
        {
            if (!installed || fault || GameClock.Instance == null) return null;
            double now = GameClock.Instance.GetTimeAsDouble();
            return requests.GetValue(fish, _ => new SurfaceDemandSample(now)).Snapshot(now);
        }
    }
}
