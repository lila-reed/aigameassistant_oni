using System;
using System.Runtime.CompilerServices;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只在已查询的站点完成原生产物生成方法后计数。自然蜕皮和单独的进度清零不经过这里。</summary>
    internal static class ShearMeter
    {
        private static ConditionalWeakTable<GameObject, ShearSample> samples =
            new ConditionalWeakTable<GameObject, ShearSample>();
        private static bool installed, fault;

        internal static void Install()
        {
            if (installed || fault) return;
            try
            {
                var types = new[] { typeof(GameObject), typeof(GameObject), typeof(Tag), typeof(float) };
                var ground = AccessTools.Method(typeof(ShearingStationConfig), "DropShearable", types);
                var water = AccessTools.Method(typeof(UnderwaterShearingStationConfig), "StoreShearable", types);
                if (ground?.ReturnType != typeof(void) || water?.ReturnType != typeof(void))
                    throw new MissingMethodException("ShearingStation output");
                var owner = new Harmony("Lila.OniMcp.ShearMeter");
                owner.Patch(ground, postfix: new HarmonyMethod(AccessTools.Method(typeof(ShearMeter), nameof(Ground))));
                owner.Patch(water, postfix: new HarmonyMethod(AccessTools.Method(typeof(ShearMeter), nameof(Water))));
                installed = true;
            }
            catch (Exception e) { Disable(e); }
        }

        internal static void Reset() { samples = new ConditionalWeakTable<GameObject, ShearSample>(); }

        private static void Disable(Exception e)
        {
            fault = true;
            Reset();
            Debug.LogWarning("[Lila.OniMcp] shearing meter disabled: " + e.GetType().Name);
        }

        // 地面站的第一个参数是牧民，水下站的第一个参数才是站点。
        private static void Ground(GameObject __1, Tag __2, float __3, bool __runOriginal)
        {
            if (!__runOriginal || !installed || fault || __1 == null) return;
            try
            {
                var station = __1.GetSMI<RanchableMonitor.Instance>()?.TargetRanchStation;
                if (station != null) Observe(station.gameObject, __1, __2, __3);
            }
            catch (Exception e) { Disable(e); }
        }

        private static void Water(GameObject __0, GameObject __1, Tag __2, float __3, bool __runOriginal)
        {
            if (!__runOriginal || !installed || fault) return;
            try { Observe(__0, __1, __2, __3); }
            catch (Exception e) { Disable(e); }
        }

        private static void Observe(GameObject station, GameObject animal, Tag item, float kg)
        {
            if (station == null || animal == null || !samples.TryGetValue(station, out var meter)) return;
            var clock = GameClock.Instance;
            if (clock == null) return;
            int cell = Grid.PosToCell(animal);
            if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell)) return;
            var id = animal.GetComponent<KPrefabID>();
            meter.Record(clock.GetTimeAsDouble(), animal.GetInstanceID(), id?.PrefabTag.Name, item.Name, kg,
                animal.GetComponent<PrimaryElement>()?.Temperature);
        }

        internal static JObject Read(GameObject station)
        {
            if (!installed || fault || GameClock.Instance == null || station == null) return null;
            string prefab = station.GetComponent<KPrefabID>()?.PrefabTag.Name;
            if (prefab != ShearingStationConfig.ID && prefab != UnderwaterShearingStationConfig.ID) return null;
            double now = GameClock.Instance.GetTimeAsDouble();
            if (!samples.TryGetValue(station, out var meter))
            {
                meter = new ShearSample(now);
                samples.Add(station, meter);
            }
            return meter.Snapshot(now);
        }
    }
}
