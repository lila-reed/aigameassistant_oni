using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;
using Opinion = ColonyDiagnostic.DiagnosticResult.Opinion;

namespace Lila.OniMcp
{
    /// <summary>只取存活复制人的组件和游戏已维护的诊断。没有受困报警时不做任何可达性测试。</summary>
    internal static class DashboardCrew
    {
        private static bool Candidate(KPrefabID id) => id.HasTag(GameTags.Idle) ||
            id.HasTag(GameTags.RecoveringBreath) || id.HasTag(GameTags.MakingMess);

        // 原生诊断在找到第一人时停止。只有同世界同时有其他空闲者时才需补查。
        private static bool Trapped(MinionIdentity dupe, int world, KPrefabID id, Navigator nav)
        {
            if (world < 0 || !Candidate(id) || nav == null) return false;
            var diagnostics = ColonyDiagnosticUtility.Instance;
            if (diagnostics == null) return false;
            TrappedDuplicantDiagnostic check;
            try { check = diagnostics.GetDiagnostic<TrappedDuplicantDiagnostic>(world); }
            catch (KeyNotFoundException) { return false; }
            if (check == null || check.LatestResult.opinion != Opinion.Bad) return false;
            if (check.LatestResult.clickThroughTarget?.second == dupe.gameObject) return true;
            foreach (var other in Components.LiveMinionIdentities)
            {
                if (other == null || other == dupe || other.GetMyWorldId() != world ||
                    Candidate(other.GetComponent<KPrefabID>())) continue;
                var approach = other.GetComponent<IApproachable>();
                if (approach != null && nav.CanReach(approach)) return false;
            }
            return CanEscape != null && !(bool)CanEscape.Invoke(check, new object[] { dupe, nav });
        }

        private static readonly System.Reflection.MethodInfo CanEscape =
            HarmonyLib.AccessTools.Method(typeof(TrappedDuplicantDiagnostic), "CanReachAnyEscape");

        private static string Status(GameObject go, KPrefabID prefab, bool trapped, bool idle, bool moving, Chore chore)
        {
            if (go.GetSMI<SuffocationMonitor.Instance>()?.IsSuffocating() == true) return "窒息";
            if (prefab.HasTag(GameTags.Incapacitated)) return "失去行动力";
            if (trapped) return "受困";
            if (go.GetSMI<ScaldingMonitor.Instance>()?.IsScalding() == true) return "烫伤";
            if (go.GetSMI<CalorieMonitor.Instance>()?.IsStarving() == true) return "饥饿";
            if (prefab.HasTag(GameTags.RecoveringBreath)) return "换气中";
            if (idle) return "空闲";
            if (moving) return "移动中";
            if (chore == null) return "等待中";
            return "进行中";
        }

        internal static JObject Read()
        {
            var crew = new JArray();
            int idleCount = 0, trappedCount = 0;
            float baseKcal = 1000f * MinionIdentity.GetCalorieBurnMultiplier();
            foreach (var identity in Components.LiveMinionIdentities)
            {
                if (identity == null) continue;
                var go = identity.gameObject;
                var prefab = go.GetComponent<KPrefabID>();
                int world = identity.GetMyWorldId();
                var driver = go.GetComponent<ChoreDriver>();
                var chore = driver?.GetCurrentChore();
                var nav = go.GetComponent<Navigator>();
                bool idle = prefab.HasTag(GameTags.Idle) || chore is IdleChore;
                bool trapped = Trapped(identity, world, prefab, nav);
                if (idle) ++idleCount;
                if (trapped) ++trappedCount;
                bool bionic = identity.model == GameTags.Minions.Models.Bionic;
                var battery = bionic ? go.GetSMI<BionicBatteryMonitor.Instance>() : null;
                float? charge = null;
                if (battery != null && battery.ElectrobankCountCapacity > 0)
                    charge = Mathf.Clamp01(battery.CurrentCharge / (120000f * battery.ElectrobankCountCapacity)) * 100f;
                string action = idle ? "空闲" : chore?.choreType?.Name;
                string target = null;
                var obj = chore?.target?.gameObject;
                if (!idle && obj != null && obj != go) target = STRINGS.UI.StripLinkFormatting(obj.GetProperName());
                crew.Add(new JObject {
                    ["id"] = prefab.InstanceID, ["name"] = identity.GetProperName(), ["world"] = world,
                    ["action"] = string.IsNullOrWhiteSpace(action) ? "等待任务" : STRINGS.UI.StripLinkFormatting(action),
                    ["target"] = target,
                    ["status"] = Status(go, prefab, trapped, idle, nav?.IsMoving() == true, chore),
                    ["idle"] = idle, ["trapped"] = trapped, ["bionic"] = bionic,
                    ["stressPercent"] = go.GetSMI<StressMonitor.Instance>()?.stress?.value,
                    ["batteryPercent"] = charge, ["kcalPerCycle"] = bionic ? 0f : baseKcal
                });
            }
            return new JObject { ["crew"] = crew, ["idle"] = idleCount, ["trapped"] = trappedCount };
        }
    }
}
