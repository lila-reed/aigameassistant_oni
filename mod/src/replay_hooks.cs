using System;
using HarmonyLib;
using System.Collections.Generic;
using Newtonsoft.Json.Linq;
using UnityEngine;

namespace Lila.OniMcp
{
    /// <summary>通过原生任务和 Workable 生命周期写入精简回放事件。</summary>
    internal static class ReplayHooks
    {
        /// <summary>复制人选择、开始和结束任务事件接收器。</summary>
        internal static Action<JObject> Crew;
        /// <summary>设备实际开始、停止或完成工作事件接收器。</summary>
        internal static Action<JObject> Device;

        // 完工会同步销毁施工对象并结束任务。仅为正在工作的复制人保留编号和类型，不留 Unity 对象。
        private struct Job
        {
            internal int target, id;
            internal string type;
        }
        private static readonly Dictionary<int, Job> workers = new Dictionary<int, Job>();
        internal static void Reset() => workers.Clear();

        /// <summary>玩家/调度器选中任务；Context 提供原生优先级。</summary>
        [HarmonyPatch(typeof(ChoreDriver), nameof(ChoreDriver.SetChore))]
        private static class ChoreSelectedPatch
        {
            // SetChore 内会同步调用 BeginChore，先记调度意图，随后由实际进入状态的事件确认。
            private static void Prefix(ChoreDriver __instance, Chore.Precondition.Context context)
            {
                var sink = Crew;
                if (sink == null || context.chore == null) return;
                try
                {
                    if (__instance.GetCurrentChore() == context.chore) return;
                    var data = CrewEvent("chore_selected", __instance, context.chore);
                    if (data == null) return;
                    data["personalPriority"] = context.personalPriority;
                    data["priority"] = context.priority;
                    data["priorityMod"] = context.priorityMod;
                    data["interruptPriority"] = context.interruptPriority;
                    data["cost"] = context.cost;
                    data["masterPriority"] = context.masterPriority.priority_value;
                    SafeInvoke(sink, data);
                }
                catch { }
            }
        }

        /// <summary>复制人真正进入任务状态后记录开始。</summary>
        [HarmonyPatch(typeof(ChoreDriver.StatesInstance), nameof(ChoreDriver.StatesInstance.BeginChore))]
        private static class ChoreBeginPatch
        {
            private static void Prefix(ChoreDriver.StatesInstance __instance)
            {
                var sink = Crew;
                if (sink == null) return;
                try { SafeInvoke(sink, CrewEvent("chore_started", __instance.master, __instance.GetNextChore())); }
                catch { }
            }
        }

        /// <summary>任务结束前读取原任务与原生结束原因。</summary>
        [HarmonyPatch(typeof(ChoreDriver.StatesInstance), nameof(ChoreDriver.StatesInstance.EndChore))]
        private static class ChoreEndPatch
        {
            private static void Prefix(ChoreDriver.StatesInstance __instance, string reason)
            {
                var sink = Crew;
                if (sink == null) return;
                try
                {
                    var chore = __instance.GetCurrentChore();
                    if (chore == null) return;
                    var data = CrewEvent("chore_ended", __instance.master, chore);
                    if (data == null) return;
                    data["reason"] = reason;
                    // 原生 SignalStop 还会在工地替换为成品时发生，不能用它推断施工失败。
                    SafeInvoke(sink, data);
                }
                catch { }
            }
        }

        /// <summary>Workable 原生工作生命周期；StopWork 的 aborted 保留在回放数据中。</summary>
        [HarmonyPatch(typeof(Workable), nameof(Workable.StartWork))]
        private static class WorkStartedPatch
        {
            private static void Prefix(Workable __instance, WorkerBase worker_to_start)
                => EmitWork("work_started", __instance, worker_to_start, null);
            private static void Postfix(Workable __instance, WorkerBase worker_to_start)
                => CrewAudit.Work(__instance, worker_to_start);
        }

        [HarmonyPatch(typeof(Workable), nameof(Workable.StopWork))]
        private static class WorkStoppedPatch
        {
            private static void Prefix(Workable __instance, WorkerBase workerToStop, bool aborted)
                => EmitWork("work_stopped", __instance, workerToStop, aborted);
        }

        [HarmonyPatch(typeof(Workable), nameof(Workable.CompleteWork))]
        private static class WorkCompletedPatch
        {
            private static void Prefix(Workable __instance, WorkerBase worker)
                => EmitWork("work_completed", __instance, worker, false);
        }

        private static JObject CrewEvent(string code, ChoreDriver driver, Chore chore)
        {
            var identity = driver == null ? null : driver.GetComponent<MinionIdentity>();
            var prefab = driver == null ? null : driver.GetComponent<KPrefabID>();
            if (identity == null || prefab == null || chore == null) return null;
            var data = new JObject { ["event"] = code, ["dupeId"] = prefab.InstanceID, ["name"] = identity.GetProperName(), ["chore"] = chore.choreType.Id };
            AddPriority(data, chore);
            AddTarget(data, chore.target);
            return data;
        }

        private static void AddPriority(JObject data, Chore chore)
        {
            if (chore == null) return;
            data["choreId"] = chore.id;
            data["masterPriority"] = chore.masterPriority.priority_value;
            data["priority"] = chore.choreType.priority;
            data["priorityMod"] = chore.priorityMod;
        }

        private static void AddTarget(JObject data, IStateMachineTarget target)
        {
            if (target == null || target.isNull || target.gameObject == null) return;
            var go = target.gameObject;
            if (!Visible(go) || go.GetComponent<MinionIdentity>() != null) return;
            var id = go.GetComponent<KPrefabID>();
            if (id != null)
            {
                data["deviceId"] = id.InstanceID;
                data["prefab"] = id.PrefabID().Name;
            }
            AddPosition(data, go);
        }

        private static void EmitWork(string code, Workable workable, WorkerBase worker, bool? aborted)
        {
            var sink = Device;
            if (sink == null) return;
            try
            {
                var identity = worker == null ? null : worker.GetComponent<MinionIdentity>();
                var dupe = worker == null ? null : worker.GetComponent<KPrefabID>();
                if (identity == null || dupe == null || workable == null) return;
                if (!Visible(workable.gameObject) || workable.gameObject == worker.gameObject) return;
                var device = workable.GetComponent<KPrefabID>();
                var data = new JObject { ["event"] = code, ["dupeId"] = dupe.InstanceID, ["name"] = identity.GetProperName() };
                if (device != null)
                {
                    data["deviceId"] = device.InstanceID;
                    data["prefab"] = device.PrefabID().Name;
                }
                if (aborted.HasValue) data["aborted"] = aborted.Value;
                var chore = worker.GetComponent<ChoreDriver>()?.GetCurrentChore();
                int actor = dupe.InstanceID;
                int target = device == null ? int.MinValue : device.InstanceID;
                if (code == "work_started") workers.Remove(actor);
                if (workers.TryGetValue(actor, out var job) && job.target == target)
                {
                    data["chore"] = job.type;
                    data["choreId"] = job.id;
                }
                else if (chore != null)
                {
                    data["chore"] = chore.choreType.Id;
                    AddPriority(data, chore);
                    if (code == "work_started") workers[actor] = new Job { target = target, id = chore.id, type = chore.choreType.Id };
                }
                if (code == "work_stopped") workers.Remove(actor);
                AddPosition(data, workable.gameObject);
                SafeInvoke(sink, data);
            }
            catch { }
        }

        private static bool Visible(GameObject go)
        {
            int cell = Grid.PosToCell(go);
            return Grid.IsWorldValidCell(cell) && Grid.IsVisible(cell);
        }

        private static void AddPosition(JObject data, GameObject go)
        {
            int cell = Grid.PosToCell(go);
            if (!Grid.IsValidCell(cell)) return;
            Grid.CellToXY(cell, out int x, out int y);
            data["world"] = Grid.WorldIdx[cell]; data["x"] = x; data["y"] = y;
        }

        private static void SafeInvoke(Action<JObject> sink, JObject data)
        {
            if (data == null) return;
            try { sink?.Invoke(data); } catch { }
        }
    }
}
