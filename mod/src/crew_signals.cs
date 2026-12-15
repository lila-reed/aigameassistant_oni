using System;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>按模拟时钟采样。暂停、切换窗口和帧率不会累加闲置时长。</summary>
    internal sealed class CrewSignals
    {
        private const double IDLE_THRESHOLD_SECONDS = 30, DEATH_RETENTION_SECONDS = 180;
        private readonly Dictionary<int, double> idleSince = new Dictionary<int, double>();
        private readonly Dictionary<int, JObject> deaths = new Dictionary<int, JObject>();

        /// <summary>仅接收实际死亡回调，失去行动能力、离开视野或换星球都不算死亡。</summary>
        internal void Death(MinionIdentity identity)
        {
            if (identity == null || GameClock.Instance == null) return;
            var prefab = identity.GetComponent<KPrefabID>();
            if (prefab == null) return;
            int cell = Grid.PosToCell(identity.gameObject);
            var data = Position(identity, prefab.InstanceID, cell);
            data["at"] = GameClock.Instance.GetTimeAsDouble();
            deaths[prefab.InstanceID] = data;
        }

        private static JObject Position(MinionIdentity identity, int id, int cell)
        {
            var data = new JObject { ["id"] = id, ["name"] = identity.GetProperName() };
            if (!Grid.IsValidCell(cell)) return data;
            Grid.CellToXY(cell, out int x, out int y);
            data["world"] = Grid.WorldIdx[cell];
            data["x"] = x;
            data["y"] = y;
            return data;
        }

        /// <summary>所有已知复制人都要关注。每条报告包含实际世界，宿主跨世界时只提醒。</summary>
        internal void Sample(Action<string, string, string, JObject> emit)
        {
            double now = GameClock.Instance.GetTimeAsDouble();
            foreach (var id in new List<int>(deaths.Keys))
            {
                var data = deaths[id];
                if (now - (double)data["at"] >= DEATH_RETENTION_SECONDS) deaths.Remove(id);
                else emit("death", "dupe:" + id, (string)data["name"] + " 已死亡", data);
            }
            var seen = new HashSet<int>();
            foreach (var identity in Components.LiveMinionIdentities)
            {
                if (identity == null) continue;
                var go = identity.gameObject;
                var prefab = go.GetComponent<KPrefabID>();
                int cell = Grid.PosToCell(go);
                if (prefab == null || !Grid.IsValidCell(cell)) continue;
                int id = prefab.InstanceID;
                string subject = "dupe:" + id;
                var data = Position(identity, id, cell);
                string name = (string)data["name"];
                var sm = go.GetComponent<StateMachineController>();
                if (sm != null)
                {
                    if (sm.GetSMI<SuffocationMonitor.Instance>()?.IsSuffocating() == true)
                        emit("suffocating", subject, name + " 正在窒息", data);
                    if (sm.GetSMI<CalorieMonitor.Instance>()?.IsStarving() == true)
                        emit("starving", subject, name + " 正在挨饿", data);
                    var stress = sm.GetSMI<StressMonitor.Instance>();
                    if (stress?.stress != null && (stress.stress.value >= 60f || stress.IsStressed()))
                        emit("high_stress", subject, name + " 压力过高", new JObject(data) { ["stress"] = stress.stress.value });
                    if (sm.GetSMI<ScaldingMonitor.Instance>()?.IsScalding() == true)
                        emit("scalding", subject, name + " 正在烫伤", data);
                }
                var health = go.GetComponent<Health>();
                if (health != null && health.maxHitPoints > 0 && (health.IsDefeated() || health.percent() <= 0.25f))
                    emit("health_critical", subject, name + " 生命值危急", new JObject(data) { ["healthFraction"] = health.percent() });
                var resume = go.GetComponent<MinionResume>();
                if (resume != null && resume.AvailableSkillpoints > 0)
                    emit("skill_point", subject, name + " 有可用技能点", new JObject(data) { ["availableSkillPoints"] = resume.AvailableSkillpoints });
                if (!(prefab.HasTag(GameTags.Idle) || go.GetComponent<ChoreDriver>()?.GetCurrentChore() is IdleChore) ||
                    go.GetComponent<Schedulable>()?.GetSchedule()?.GetCurrentScheduleBlock()?.allowed_types.Contains(Db.Get().ScheduleBlockTypes.Work) != true)
                    continue;
                seen.Add(id);
                if (!idleSince.TryGetValue(id, out double start) || start > now) idleSince[id] = now;
                else if (now - start >= IDLE_THRESHOLD_SECONDS)
                    emit("idle", subject, name + " 工作时持续空闲", new JObject(data) { ["idleSeconds"] = Math.Floor(now - start) });
            }
            foreach (var id in new List<int>(idleSince.Keys)) if (!seen.Contains(id)) idleSince.Remove(id);
        }
    }
}
