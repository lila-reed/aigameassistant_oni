using System;
using HarmonyLib;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>已建成设备的原生运行转换。不保留每栋建筑的引用或去重表。</summary>
    internal static class ReplayMachines
    {
        internal static Action<JObject> Device;
        private static bool failed;

        /// <summary>仅在打开设备记录时建立基线，不循环扫描设施。</summary>
        internal static void Sample()
        {
            foreach (var building in Components.BuildingCompletes.Items)
                if (building != null) Capture(building.GetComponent<Operational>(), "device_state");
        }

        /// <summary>运行与可用性是独立信号。不可用时保留原生的未满足条件名。</summary>
        private static void Capture(Operational op, string code)
        {
            try
            {
                if (Device == null || op == null || op.GetComponent<BuildingComplete>() == null) return;
                int cell = Grid.PosToCell(op.gameObject);
                if (!Grid.IsWorldValidCell(cell) || !Grid.IsVisible(cell)) return;
                var id = op.GetComponent<KPrefabID>();
                if (id == null) return;
                var xy = Grid.CellToXY(cell);
                var data = new JObject
                {
                    ["event"] = code,
                    ["deviceId"] = id.InstanceID,
                    ["prefab"] = id.PrefabID().Name,
                    ["world"] = (int)Grid.WorldIdx[cell],
                    ["x"] = xy.x,
                    ["y"] = xy.y,
                    ["active"] = op.IsActive,
                    ["operational"] = op.IsOperational
                };
                if (!op.IsOperational)
                {
                    var unmet = new JArray();
                    foreach (var flag in op.Flags) if (!flag.Value && unmet.Count < 6) unmet.Add(flag.Key.Name);
                    data["unmet"] = unmet;
                }
                Device(data);
            }
            catch (Exception e)
            {
                if (!failed) Debug.LogWarning("[Lila.OniMcp] Device replay: " + e.Message);
                failed = true;
            }
        }

        /// <summary>保存和跨周期也会调用 AddTimeData，因此只接受发生变化的采样。</summary>
        [HarmonyPatch(typeof(Operational), "AddTimeData")]
        private static class ActiveChanged
        {
            private static void Prefix(Operational __instance, out bool __state) => __state = __instance.IsActive;
            private static void Postfix(Operational __instance, bool __state)
            {
                if (Device != null && __state != __instance.IsActive)
                    Capture(__instance, __instance.IsActive ? "device_started" : "device_stopped");
            }
        }

        [HarmonyPatch(typeof(Operational), "UpdateOperational")]
        private static class OperationalChanged
        {
            private static void Prefix(Operational __instance, out bool __state) => __state = __instance.IsOperational;
            private static void Postfix(Operational __instance, bool __state)
            {
                if (Device != null && __state != __instance.IsOperational)
                    Capture(__instance, __instance.IsOperational ? "device_operational" : "device_unavailable");
            }
        }
    }
}
