using System;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>只观测原生事件，不修改复制人状态、订单或模拟速度。事件失败时显式标记证据缺口。</summary>
    internal static class CrewAudit
    {
        private static McpCrewAudit meter = new McpCrewAudit();
        internal static void Reset() => meter = new McpCrewAudit();
        internal static void Observe(double time) => meter.Observe(time);
        internal static JObject Read(JObject query)
        {
            McpInput.Only(query, "group", "details");
            if (query["details"] != null && query["details"].Type != JTokenType.Boolean)
                throw new ArgumentException("Expected boolean details");
            return meter.Read(GameClock.Instance.GetTimeAsDouble(), (bool?)query["details"] == true);
        }

        private static void Failed(Exception error)
        {
            meter.Fault();
            Debug.LogWarning("[Lila.OniMcp] Crew audit event lost: " + error.Message);
        }
        internal static void Record(string kind, GameObject go, string source)
        {
            try
            {
                if (Game.Instance == null || GameClock.Instance == null || go == null ||
                    go.GetComponent<MinionIdentity>() == null) return;
                int cell = Grid.PosToCell(go);
                Grid.CellToXY(cell, out int x, out int y);
                meter.Add(kind, go.GetComponent<KPrefabID>().InstanceID, GameClock.Instance.GetTimeAsDouble(),
                    Grid.IsValidCell(cell) ? Grid.WorldIdx[cell] : -1, x, y, source);
            }
            catch (Exception error) { Failed(error); }
        }

        // 两种地面睡眠和正常睡床都叫 Sleep，待实际开始使用 Sleepable 后才判断。
        [HarmonyPatch(typeof(Sleepable), "OnStartWork")]
        private static class SleepStarted
        {
            private static void Postfix(Sleepable __instance, WorkerBase worker)
            {
                try
                {
                    bool floor = __instance.effectName == "FloorSleep" || __instance.effectName == "PassedOutSleep" ||
                        __instance.GetComponent<Building>() == null;
                    Record(floor ? "floorSleep" : "bedSleep", worker.gameObject, __instance.effectName);
                }
                catch (Exception error) { Failed(error); }
            }
        }

        // PeeChore.running 产生原生 ToiletIncident 报告。包括穿密闭服时的失禁，不按地面污水推断。
        [HarmonyPatch(typeof(PeeChore.States), nameof(PeeChore.States.InitializeStates))]
        private static class Accident
        {
            private static void Postfix(PeeChore.States __instance)
            {
                __instance.running.Enter("OniMcpObserveAccident", smi =>
                    Record("accident", smi.gameObject, "PeeChore"));
            }
        }
        [HarmonyPatch(typeof(StressMonitor), nameof(StressMonitor.InitializeStates))]
        private static class StressBreak
        {
            private static void Postfix(StressMonitor __instance)
            {
                __instance.stressed.tier2.Enter("OniMcpObserveStressBreak", smi =>
                    Record("stressBreak", smi.gameObject, "StressedHadEnough"));
            }
        }
        [HarmonyPatch(typeof(Toilet), nameof(Toilet.Flush))]
        private static class OuthouseUsed
        {
            private static void Postfix(WorkerBase worker)
            {
                if (worker != null) Record("toilet", worker.gameObject, "Outhouse");
            }
        }

        // 只记实际穿着 AtmoSuit 执行的工作，排除单纯移动与穿脱动作。
        internal static void Work(Workable target, WorkerBase worker)
        {
            try
            {
                if (worker == null || target == null || target is Sleepable || target is SuitLocker.ReturnSuitWorkable) return;
                var suit = worker.GetComponent<SuitEquipper>()?.IsWearingAirtightSuit();
                if (suit != null && suit.GetComponent<KPrefabID>().HasTag(GameTags.AtmoSuit))
                    Record("suitedWork", worker.gameObject, target.GetType().Name);
            }
            catch (Exception error) { Failed(error); }
        }

        // 只计已经实际掉落的普通哈奇肉，排除未探索区域、其它变种和供应箱。
        [HarmonyPatch(typeof(Butcherable), nameof(Butcherable.CreateDrops))]
        private static class HatchDrops
        {
            private static void Postfix(Butcherable __instance, GameObject[] __result)
            {
                try
                {
                    var source = __instance.GetComponent<KPrefabID>();
                    if (source == null || (source.PrefabTag.Name != "Hatch" && source.PrefabTag.Name != "HatchBaby")) return;
                    int cell = Grid.PosToCell(__instance);
                    if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell) || __result == null) return;
                    Grid.CellToXY(cell, out int x, out int y);
                    foreach (var item in __result)
                    {
                        if (item == null || item.GetComponent<KPrefabID>()?.PrefabTag.Name != "Meat") continue;
                        meter.Add("hatchMeat", source.InstanceID, GameClock.Instance.GetTimeAsDouble(),
                            Grid.WorldIdx[cell], x, y, source.PrefabTag.Name, item.GetComponent<PrimaryElement>().Mass,
                            item.GetComponent<Edible>().Calories / 1000.0);
                    }
                }
                catch (Exception error) { Failed(error); }
            }
        }
    }
}
